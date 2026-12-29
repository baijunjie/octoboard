# Remote daemons

The macOS and Windows applications show, besides their own daemon, the daemons of other machines the owner reaches by
Direct connection or SSH: a Linux server's (see `docs/product/server-form.md`) or another of the owner's desktops' (see "Remote access to
the desktop application's daemon" in `docs/product/who-can-reach-the-daemon.md`). Such a machine is a **remote
device**, the word the application uses for it throughout, and the daemon on it its **remote daemon**; the application's
own words say daemon only of the daemon process itself (its version, updating or restarting it). Each remote daemon is
shown in a window of its own, a **remote window**, used as the local daemon's window is; the local daemon's window is
the **main window**. The remote devices the owner has saved are listed, added and connected to on the main window's
**Remote devices page** (see `docs/product/remote-devices-page.md`). How the application signs in to a remote device
is in `docs/product/signing-in-to-remote-daemons.md`, and the key of its own it can add there in
`docs/product/this-computers-key-on-remote-hosts.md`. What reaching a daemon over SSH means for its security is in
`docs/product/who-can-reach-the-daemon.md`. A browser has none of this. The iOS app keeps saved remote
daemons of its own, its devices, described in `docs/product/remote-devices-in-the-ios-app.md`.

## Direct connection

A saved device can have a pairing, SSH settings or both. Existing SSH records need no migration. Pairing
adds a flag to the device record and keeps the grant and private keys together in the macOS login keychain or
Windows Credential Manager, separate from SSH keys. The application records expiring digests of attempted
invitations locally. It never saves a pairing link. Pairing again checks the computer public key, even when
the service address changes. A missing credential can be replaced with a fresh pairing.

Opening a paired computer tries Direct first. A successful connection must deliver a compatible control
greeting before its window opens. A generation mismatch at launch or on reconnect appears on the device page and in the launch
report. An older daemon can be updated via configured SSH at the owner's request, subject to the daemon's
own update support. A Direct-only device has no SSH updater, browser tunnel or launch action.

Each window authenticates local control and terminal upgrades on its own loopback listener. The listener
removes the local key before passing the upgrade to an authenticated stream. Direct does not forward
loopback addresses or sign-in callbacks. Paste the browser's full callback address to finish signing in.
The window keeps its layout and settings when either connection method is added.

Temporary loss keeps the window open. Streams share one reconnect attempt, with delays capped at 30 seconds.
Service backoff and Retry-After still apply to manual retries. At most four pair or reconnect attempts run
at once. The owner may switch to configured SSH for an unreachable device, timeout, service limit, disabled
service or temporarily locked credential store. A revoked pairing or identity mismatch blocks SSH.
The device retains this restriction across application restarts, SSH edits and later connection failures.
A fresh pairing or a verified Direct greeting clears it. Losing access or encountering an
incompatible Direct version ends the Direct window.

## One window per daemon

Every daemon the application shows has one window, and no daemon has two: the main window for the local daemon, and one
remote window for each connected remote daemon. Two saved remote devices that name the same SSH destination (the same
user, host and SSH port, as each names them: a User or SSH port left blank counts as blank, whatever the SSH
configuration fills it in with) are the same daemon, unless the one pins another host key than the server the other is
connected to was verified by. Each window shows only its own daemon's workspaces, projects, sessions and notifications,
and is independent of the others.

**A remote device whose address is changed while it is connected is still that daemon** where the connection held for it
is signed in to the same account of the same server: the user the changed device signs in as (as the SSH configuration
resolves it) is the one the connection signed in as, and the host key pinned for it is the one the server was verified
by. Opening it brings its window forward, or opens the browser at it again, and makes no second connection. The
connection itself is not touched while it is up, though it was made to the earlier address; from that opening on, it is
made again at the address now saved once it has dropped. Until then it counts as a connection to the earlier address,
which is the one its window's Access section names.

**One changed to another user or another host key, or to another address with no host key pinned, is another daemon.**
So is one whose new address cannot be worked out. Opening it makes a connection of its own, beside the one held
before, which stays with its window or browser until the owner ends it. Until then the Remote devices page counts the
earlier connection among those held and shows the device as not connected.

This goes by the saved remote device: another one that names the same account and server at a different address opens a
window of its own. And it goes by the address as saved: a device nobody edited is the same daemon even where its User is
blank and the SSH configuration has come to give another one, until its connection ends.

What a window remembers of its daemon — the selected workspace, the sidebar's view, the file browsers' state, the right
pane's panels, the shell terminals' tabs — is kept per daemon, under the SSH destination for a remote one, so one window
neither changes nor removes another's. So is its layout — which panes show, their widths, the composer's height, the
split of a content search: a remote daemon's window opens with the layout the main window has while it has none of its
own, and keeps its own once it changes it. Every setting the client keeps for itself rather than the daemon — the
appearance, the sorting, the conversation view font size, the terminals' scroll speed, the Markdown style, the message
composer and its send key, the keyboard shortcuts, the file viewer's view choices — is each window's own too, a remote
daemon's window starting from the main window's value once (see `docs/product/settings-the-client-keeps.md`). The
language is the daemon's: each window shows the one its own daemon holds (see `docs/product/language.md`). Each
window's size and position are remembered on their own (see "The window's size and position across launches" in
`docs/product/window-size-and-position.md`).

## Where remote devices are reached from

The Remote devices page, and the saved remote devices, are offered in these places, each listing the same items in
the same order: **Remote Devices**; then each saved remote device by its name, in the order they were saved, or, with
none saved, a line that cannot be chosen saying there are none; then **Open This Mac's Window** (on Windows, this
PC's).

- **On macOS, the Remote menu** of the application menu, between View and Window, and the **Dock icon's menu**, below
  the open windows the system lists there (macOS places an application's own Dock menu items there).
- **On Windows, the system menu of every window** (the menu the title bar's icon and `Alt+Space` open), after the
  system's own items and a separator, and the **taskbar's jump list**: Remote devices and this PC's window as its
  tasks, and the saved remote devices in a category of their own named after the Remote menu. Windows labels them in
  sentence case, as its own menus are. A jump list item starts the application when it is not running, and reaches the
  running one otherwise. Once the clean-up before uninstalling has removed the jump list, the application does not
  write it again until it next starts (see `docs/product/clean-up-before-uninstalling.md`).

They are worded in the main window's language and follow a change of it, and of the saved remote devices, at once.

- **Remote Devices** shows and focuses the main window, bringing it back from the background or from being hidden,
  with its Remote devices page shown (see `docs/product/remote-devices-page.md`).
- **A saved remote device** brings forward its window where it has one, or opens the system's browser at it again where
  its connection is held for the browser (see "Opening a remote daemon in the browser" below). Otherwise it connects to
  that daemon at once, as Connect on the Remote devices page does, and the daemon's window opens once it is connected.
  Nothing is shown while it connects. Where the connection has something to ask or report — a password, a host key to
  confirm, a failure — the main window comes forward and its Remote devices page shows it (see "What is handed to the
  page" in `docs/product/remote-devices-page.md`). Where the daemon is no longer saved, or the saved ones cannot be
  read, the Remote devices page is shown.
- **Open This Mac's Window** shows and focuses the main window, bringing it back from the background or from being
  hidden.

**The main window's rail** has a **Remote devices** button (see "The rail" in `docs/product/window-layout.md`), with
the number of connections held — in a remote window or for the browser — in a badge, which opens the Remote devices
page (see "Opening and leaving the page" in `docs/product/remote-devices-page.md`). A remote window, and a browser, have
no such button.

The menu bar icon's menu has a tab for each connected remote daemon (see `docs/product/menu-bar-icon.md`); it offers no
way to connect, add, edit or remove one, nor shows the Remote devices page.

## Saved remote devices

The application keeps the remote devices the owner has added, for each: a name, the SSH host, the SSH port and the user
where given, how it signs in (and a private key file's path where one is given), the host key fingerprint pinned for it,
the path of `octoboardd` on that machine where it is not found by itself, and what it knows of this computer's key
there: whether the owner said no to it or turned it off, and, for a key it installed, the file its line was added to,
what the line is marked with, how the daemon signed in before it, where the key is installed and whether it has signed
in there itself (see `docs/product/this-computers-key-on-remote-hosts.md`). They are this computer's, in
`remote-daemons.json` beside the window state (see `docs/product/files-octoboard-owns.md`); no daemon holds them, and no
configuration export carries them. **No password, passphrase or pasted private key is ever stored**, there or anywhere:
one is asked for when a connection needs it, and kept in memory only for that connection's reconnections.

A new remote device and a saved one are filled in on the same form, on the Remote devices page (see "The form" in
`docs/product/remote-devices-page.md`), whose fields are, in this order:

- **Name**: what the remote window, its tab, the menus and the Remote devices page show for it. Left blank, it is the
  host.
- **User**, **Host** and **SSH port** (1 to 65535). Only the host is required: a blank User or SSH port is filled in
  at each connection from the owner's SSH configuration, else with this computer's user name and 22, and the host may
  be a name that configuration defines (see "The SSH destination" in
  `docs/product/signing-in-to-remote-daemons.md`). A host or user with a space in it is refused. A host that ends in a
  port, `name:22` or `[address]:22`, is refused, the port belonging under SSH port; an IPv6 address on its own, with
  several colons, is a host, typed bare or in brackets, and one typed in brackets is saved without them (and so is the
  name a blank Name takes from it).
- **Sign-in**: **Automatic** (what a new daemon starts with), **Password**, **Private key file**, whose path is then
  given (blank for `~/.ssh/id_ed25519`), or **Private key text** (see "Sign-in methods" in
  `docs/product/signing-in-to-remote-daemons.md`). A daemon whose host has this computer's key added signs in with
  that key instead: the form says so in place of the choice, which comes back once the key is turned off (see
  `docs/product/this-computers-key-on-remote-hosts.md`). The key is never chosen on the form.
- **Path of octoboardd**, empty to begin with, which leaves it to be found by itself (see "Connecting" below).
- **Pinned host key**, shown for a saved daemon and for a new one once a fingerprint is pinned (connection details that
  carry one pin it): the fingerprint, with a danger **Clear fingerprint** button and a line saying to clear it only
  after verifying that the server's host key was replaced; or, with none pinned, a line saying it is pinned when the
  host key is confirmed at the first connection. A fingerprint is never typed in. **Clear fingerprint** first asks, in a
  destructive confirmation, **Clear the host fingerprint?**: once saved, the next connection asks to check the server's
  identity again, and sign-in keys are not affected; or, for a daemon whose host has this computer's key added, that the
  key is used only with the pinned host key, so saving asks to remove it first (see "Changing a remote device whose key
  is added" in `docs/product/this-computers-key-on-remote-hosts.md`). Cancel, Escape or the close button leave
  everything as it was; confirming only unpins it in the form, which is then saved like any other change, so nothing is
  saved, disconnected or signed in again by it. The question goes away without clearing anything once the form no longer
  shows the fingerprint it asked about (another one pinned meanwhile, or another daemon shown).

**Connection details** fill the form in: the line `octoboardd connection` prints on the server (see "Printing the
connection details" in `docs/product/daemon-command-line.md`), or the one the Access section of another desktop shows
(see `docs/product/remote-access-settings.md`), given to the form (see "Filling in from connection details" in
`docs/product/remote-devices-page.md`). Spaces around it are ignored. Such a line fills the host, the SSH port (22 where
it names none) and the user, sets the path of `octoboardd` (emptying it where the line has none), sets the name where
the line carries one, and pins the host key fingerprint where it carries one; a line that carries no fingerprint leaves
a fingerprint already pinned as it is. Fields of the line the application does not know are skipped. Text that is not
such a line fills nothing. The line itself is not saved.

A saved daemon whose host, port or user is changed is a new SSH destination. Its pinned fingerprint stays, so the next
connection holds the new destination to the same host key. What a connection already held for it then counts for is in
"One window per daemon" above. Which changes keep this computer's key where it is added, and which ask to remove it
first, is in "Changing a remote device whose key is added" in `docs/product/this-computers-key-on-remote-hosts.md`.

## Connecting

A connection to a remote daemon is made in this order, each step's failure ending it as "What a connection asks or
reports" below says:

1. **The password, or the private key text**, for a daemon that signs in with one, is asked for first, unless its
   connection is already held (Open), naming the daemon and the user it signs in as (the daemon alone where no user
   resolves), and saying it is used for this connection only and never saved.
2. **The SSH destination**: the host, user and port as the owner's SSH configuration resolves them (see "The SSH
   destination" in `docs/product/signing-in-to-remote-daemons.md`). A host reached through a proxy, or no user to sign
   in as, ends the connection here.
3. **The SSH connection** the application makes itself, to the host and port: the host name is looked up once, and the
   connection made to the addresses it gives, the lookup and reaching the host sharing one time limit of 20 seconds.
   The connection verifies the host's key against the pinned fingerprint, and signs in as the daemon's sign-in method
   says (see "Sign-in methods" in `docs/product/signing-in-to-remote-daemons.md`). A private key's passphrase is asked
   for, where the key has one, before anything is sent. A host that stops answering fails the connection rather than
   holding it.
4. **Finding `octoboardd`** on the remote machine: the path the saved daemon names, else, on a Linux or macOS host, the
   remote user's `PATH` as a command run over SSH gets it, `~/.local/bin`, `/usr/local/bin`, and the application's own
   files in `/Applications` and `~/Applications`; on a Windows host, the application's per-user install and its
   per-machine one.
5. **Reading the daemon** through `octoboardd address --json` (see "Another device reaching the daemon over SSH" in
   `docs/product/daemon-command-line.md`): its owner key, the protocol generation it speaks, its release version and
   whether it updates itself. An update of the daemon the owner asked for from the version mismatch dialog runs here,
   and the daemon is read again after it (see `docs/product/updating-a-remote-daemon.md`). A daemon of another protocol
   generation than the application's is refused here, before any window opens (see "A version mismatch" below).
6. **This computer's key**, after a login with the password or a pasted private key: the owner is asked whether to add
   it, the connection ending with the question, and it is added only where they agree (see "Asking before the key is
   added" in `docs/product/this-computers-key-on-remote-hosts.md`).
7. **Showing the daemon**: the application listens on a loopback port of its own, which the system assigns, and opens
   the daemon's window there with the owner key; each connection the window opens through that port is carried to the
   daemon by one run of `octoboardd proxy` over the SSH connection. The daemon never listens beyond its own machine's
   loopback and owner endpoint for this.

A host key confirmed at the first connection is pinned once the connection succeeds.

### What a connection asks or reports

Every question and failure of a connection is shown on the Remote devices page of the main window, as a dialog over
the window, wherever the connection was asked from: the page's own Connect or Open, or a menu's item for a saved
daemon. The page shows for it, and for a connection asked for from a menu the main window comes forward (see
"Connecting from the page" and "What is handed to the page" in `docs/product/remote-devices-page.md`); no remote window
shows one, and none is open for that daemon yet. A failure is an error alert (see "The error alert" in
`docs/product/error-alerts.md`). What the host or `octoboardd` said is under the alert's **Error details**, with
anything shaped like a key taken out.

Two kinds of connection ask and report nothing: those a launch makes, a version mismatch being only marked and
announced afterwards (see "Bringing remote windows back at launch" below), and the reconnection of a window whose
connection dropped (see "A dropped connection" below).

- **A password, a private key or a key's passphrase is needed**: the password dialog; **Paste private key**, which
  takes the key's text in a monospace text area and asks for no spelling check, autocorrection or password manager's
  fill there; or the one asking for the private key's passphrase. Each names the daemon and the user it signs in as (the
  daemon alone where no user resolves), requires its field before it connects, and says what it takes is used for this
  connection only and never saved. The text is cleared from the dialog once it is submitted or closed.

  The key's text area starts 4 lines tall and grows as a key is pasted or typed into it (see "A multi-line text
  field's height" in `docs/product/multi-line-text-fields.md`). The key is hidden to begin with, as a password field
  hides its value. While hidden, the area holds only the key's mask, a dot for each character with the key's line
  breaks kept, so neither the screen nor assistive technology is given the key: a screen reader reads only dots. What
  is typed, deleted, pasted or put over a selection in the mask is applied to the key, and the caret and selection stay
  where they are after each edit and as the key is shown or hidden. While hidden, nothing can be copied, cut or dragged
  out of the area. Shown or hidden, the area refuses undo and redo, and the yank (`Ctrl+Y` on macOS) of text killed
  from it. Beside the area, in a column level with its top, stand a **Paste** button (as described in "Copy buttons" in
  `docs/product/labels-and-tooltips.md`) and, below it, an eye button that shows the key and hides it again, named and
  drawn for what pressing it does next (show the value, or hide it).

  The mask has these limits. A text area has no secure mode, so a screen reader's typing echo can still speak the
  characters typed into it by hand; a pasted key is not spoken. A key with CRLF line endings put in by the Paste button
  shows one more dot on each line while hidden, the key itself unchanged. While hidden, `Ctrl+T` (transpose, on macOS)
  does nothing, and in WebKit `Option+Backspace` deletes everything before the caret, as in a macOS password field.
- **A host with no pinned fingerprint** (a first connection, or one after the pin was cleared): **Confirm the host
  key**, asking to check the server's key fingerprint before connecting to the daemon, with the whole fingerprint of
  the key the host presented on a line of its own (monospace, wrapping, never cut short), and saying to connect only if
  the fingerprints match. **Learn more**, folded until opened and answering nothing, gives the command that prints the
  fingerprint on the server, says that connecting pins it for the daemon and that a later host key that differs is
  refused (the server reinstalled, or the connection intercepted), and that a host key that has really changed is
  cleared on the daemon's page and confirmed again at the next connection. **Connect** connects again with that
  fingerprint confirmed, which is pinned once the connection succeeds.
- **A host whose key does not match the pinned fingerprint**: refused, in an alert saying that the server presented a
  different host key than the one pinned and the connection was refused, and that, if the server's key has really
  changed, the saved daemon is edited, its pinned host key cleared and the daemon connected again; both fingerprints
  are under Error details.
- **The host name cannot be found**, the lookup failing or giving no address: an alert titled that the host could not
  be found, naming the host, asking to check the name, and saying that a name ending in `.local` works only on the same
  local network; the resolver's own message is under Error details.
- **The SSH configuration reaches the host through a proxy**: an alert titled that the application cannot connect
  through a proxy, naming the host and the keyword (`ProxyJump` or `ProxyCommand`) set for it in `~/.ssh/config`,
  which is not supported, and suggesting an entry with the address the host stands for, where this computer can reach
  it directly.
- **No user to sign in as**: an alert saying the User field is blank, the SSH configuration gives none and this
  computer's user name is not known, asking for the field to be filled in.
- **No SSH server answers** at the host and port (refused, or no answer within the time limit, a lookup that does not
  finish in time included, which Error details words as such): an alert naming the address (the host and SSH port as
  saved, the host alone where the port is left blank), asking to check the host, the port and that the server is
  running.
- **The sign-in is refused**: an alert titled that the application could not sign in, worded by the sign-in method:
  asking to check the user and the password, the private key file, or the pasted private key (for this computer's key,
  as the saved daemon signed in before it); for an automatic sign-in, to check the user, and that the server accepts one of the owner's SSH keys,
  from the SSH agent or from `~/.ssh`.
- **The private key cannot be read**: an alert titled so, worded by the sign-in method: for a private key file, that
  the file is missing or cannot be opened, the key cannot be decoded, or the passphrase is wrong; for a pasted one,
  that it cannot be decoded, or the passphrase is wrong.
- **This computer's key is no longer accepted** (it was removed on the host): the dialog for what the saved daemon
  signed in with before the key, the password or the private key to paste, saying the server no longer accepts this
  computer's key and to sign in with the password, or paste the private key, instead. Once signed in, the owner is
  asked about the key again, as at a first connection; it is not added again without asking.
- **This computer's key was added for another user** than the saved daemon now signs in as (the SSH configuration has
  changed): the same dialog, naming the user the connection resolved to, and saying for which `user@host` the key was
  added and that connections to the remote device now sign in as another user. The key is not offered and nothing is
  asked about it (see "Changing a remote device whose key is added" in
  `docs/product/this-computers-key-on-remote-hosts.md`).
- **This computer's key could be added**, after a sign-in with the password or a pasted private key: the question
  described in "Asking before the key is added" in `docs/product/this-computers-key-on-remote-hosts.md`.
- **`octoboardd` is not found**: a dialog listing where it was looked for and asking for its path on the server;
  **Save and connect** saves the path with the daemon and connects again.
- **No daemon is running** on a server: a confirmation saying so, whose **Start daemon** runs `octoboardd start` on the
  server and connects again. A start that fails is an alert, titled that the daemon could not be started, asking to
  fix what its Error details name and try again.
- **The host's `octoboardd` is a desktop application's, and the application is not running there**: a confirmation
  saying that its daemon runs only while the application does, to open the application on that computer and try
  again, with **Try again**.
- **The daemon offers no way in**: an alert saying that the daemon cannot be connected to — a desktop application's
  daemon needs **Allow apps to connect over SSH** turned on (see "Remote access to the desktop application's daemon" in
  `docs/product/who-can-reach-the-daemon.md`), and one without the web interface cannot be connected to.
- **The daemon's way in does not answer**: an alert saying the server answered but its daemon did not, which may have
  just stopped.
- **A daemon of another version**: see "A version mismatch" below.
- **Any other failure**, one the application does not recognise included, is unexpected: its alert says something
  unexpected went wrong and offers **Report issue**.

The password, the private key text, the passphrase, a fingerprint just confirmed and the answer about this computer's
key are kept for the retries of that one connection, and dropped when it ends.

### A version mismatch

A remote daemon of another protocol generation is refused before its window opens: the dialog, on the Remote devices
page, names the daemon and the two release versions, the daemon's and this application's, and says which side is
behind. This application is never updated from here, and the daemon only where it is behind and updates itself.
- **The daemon is behind, and updates itself** (see "When the update is offered" in
  `docs/product/updating-a-remote-daemon.md`): it says the two cannot work together until the daemon is updated, and
  that it can be updated to this application's version from here. Its footer holds **Open in browser** and **Update
  daemon**, which updates the daemon and then connects to it (see `docs/product/updating-a-remote-daemon.md`, which
  also gives the dialog's states while it runs); the dialog's close button dismisses it. It opens with focus on the
  dialog itself rather than on Update daemon.
- **The daemon is behind, and does not update itself**, or this application's version turned out to have no build for
  servers: it says the two cannot work together until the daemon is updated, on the server itself. Its footer holds
  **Cancel** and **Open in browser**.
- **This application is behind**: it says they cannot work together until this application is updated. Its footer holds
  **Go to Updates**, which closes the dialog and opens Settings' Updates section in the main window, and **Open in
  browser**; the dialog's close button dismisses it.

Every variant says that the daemon's own web interface, which matches its version, can be opened in the browser
instead. **Open in browser** connects again, holding the connection for the browser (see below).

A remote daemon of the same protocol generation is connected whatever its release version. What a newer one reports
that this application does not know is handled as `docs/product/values-a-newer-daemon-sends.md` says. An older one
drops a request field added after it without a word, so a control whose field it would drop is not offered: a setting
it does not send is not shown in Settings nor found by its search, and the window behaves as the daemons released
before it did, by that setting's default. Against a daemon that sends none of the notification switches, Settings'
Notifications section shows neither its Sessions nor its Scheduled tasks group, while a waiting session still notifies
and a failed run still does. The scheduled task form offers the **Script** group, **Archive sessions automatically** and
**Catch up missed runs** only to a daemon that sends **Notify when a script's condition is not met**
(`notify_scheduled_task_condition_not_met`), which comes with them. A daemon without the catch-up
window makes up any missed run up to 24 hours old.

## Opening a remote daemon in the browser

**Open in browser** holds the connection without a window: the application listens on its loopback port as for a window,
and opens the system's default browser at that port with the owner key, where the daemon serves its own UI, of its own
version. The address, which carries the owner key, is opened by the application itself and never given to a page. Such a
connection is listed with the connected remote daemons, its state **Opened in browser**; Open in Browser on its tab in
the menu bar icon's menu opens the browser at that very connection again, and so does choosing the device in a menu, or
Open on the Remote devices page, where the device still names the same daemon (see "One window per daemon" above). It is
ended by **Disconnect** (below) and by quitting the application, and is not brought back at the next launch. No other
connection made for the same remote device replaces it, so a page open on it goes on working. While it is held, the
owner key is read again whenever the daemon's key changes, so the address it opens follows a rotation. Nothing is
forwarded for it: a loopback address its page shows opens as written, on this computer (see "Loopback addresses of the
remote machine" in `docs/product/links-and-files-in-a-remote-window.md`).

## The remote window

A remote window is opened once its daemon is connected, never before, and is used as the main window is, with these
differences:

- **Its title** is the daemon's name followed by the application's name. **Its top bar** shows the daemon's name in a
  green chip with a server glyph, read by assistive technology as the daemon on that name, in the bar's start after the
  sidebar toggle; where it sits, and when a name too long for its room fades with the whole name in a tooltip, is in
  "The top bar" in `docs/product/window-layout.md`. The chip is there on the screens shown before the daemon's state has
  arrived too, with no fixed maximum width there either.
- **Settings are the remote daemon's.** Every setting the daemon keeps is that daemon's, the language included, so the
  window shows, and its Settings change, the language the remote daemon holds (see "The language the daemon holds" in
  `docs/product/language.md`). What is the application's own is not offered there: Launch at login, Keep running in the
  background and Show menu bar icon in General (see `docs/product/general-settings.md`), the Permissions section and the
  application's updates (below). **Access** manages the remote device's connections and pairings
  while protecting the connection in use (see "In a remote window" in
  `docs/product/remote-access-settings.md`). Cleanup's Clean up before uninstalling row has no action there
  and only says where the clean-up is done (see "Which installation it speaks for" in
  `docs/product/clean-up-before-uninstalling.md`). The settings the client keeps for itself — Appearance, Sorting, the
  conversation view font size, the terminals' scroll speed, the message composer and its send key, the keyboard
  shortcuts — are this window's own, and changing them here leaves the main window's as they are (see
  `docs/product/settings-the-client-keeps.md`).
- **Nothing is opened on the remote machine, and nothing of this computer is offered for the daemon's files**: the
  actions that open on the daemon's machine — the file manager, a file's default application, the system terminal, the
  system's pickers — are left out, as everywhere but the desktop application's own window on its local daemon (see
  `docs/product/actions-that-open-on-the-daemons-machine.md`). The file viewer has **Download and open** in their
  place, opening a copy of the file on this computer (see "Files opened on this computer" in
  `docs/product/links-and-files-in-a-remote-window.md`), and Browse uses the application's directory browser, which
  lists the remote machine's directories (see "Browsing directories" in `docs/product/projects.md`). **File paths in a
  terminal are links** all the same, checked on the remote machine by the rules of any window: a click opens a file in
  the file viewer, which reads it through the remote daemon, and a folder is a link only when it has a README or index
  file to show there (see "File paths" in `docs/product/terminal-links.md`).
- **Web addresses open in this computer's browser**, one on the remote machine's own loopback through a forwarded port
  (see "Loopback addresses of the remote machine" in `docs/product/links-and-files-in-a-remote-window.md`).
- **It neither quits the application nor stops its daemon.** Quitting is the main window's (see "Quitting" in
  `docs/product/application-lifecycle.md`); the remote daemon and its sessions run on whatever the application does.
- **Its notifications and waiting count are its own daemon's**: a session waiting for the user in that daemon notifies
  through the application, a click on the notification brings this window forward and opens that session, and its
  waiting sessions count in the Dock badge (see "The raised hand" in `docs/product/session-statuses.md`). The menu bar
  icon's menu has a tab for its daemon (see `docs/product/menu-bar-icon.md`).
- On macOS, Settings… and About in the application menu open in the window focused last, so in a remote window they
  open that window's Settings. The menu is the application's, so the Settings… item's key is the main window's binding
  of Open settings, whatever this window binds it to (see "Where the shortcuts show" in
  `docs/product/keyboard-shortcuts.md`).

### Updates in a remote window

The application is updated only on its own machine, never from a remote window. A remote window shows no update notice,
no update strip, no rail upgrade entry and no "updated" notice, and starts no update check. Its Settings has an Updates
section only where its daemon updates itself (see "Which daemons update themselves" in
`docs/product/server-form-updates.md`), and it is then about that daemon alone: the version it runs, with **Update
to** where it can be brought to this application's own version, and its **Check for updates automatically** and
**Update channel** rows (see "In a remote window" in `docs/product/update-settings.md`). The remote daemon is updated
from here only to this application's version, there or from the version mismatch dialog before a window opens (see
`docs/product/updating-a-remote-daemon.md`); its own checks on request, and installing the newest release of its
channel, are done on the computer it runs on. A browser open on a daemon keeps its update features.

## A dropped connection

The loopback port a remote window is opened on is the application's from before the window opens until it closes,
reconnections included, so that the owner key is never sent to a port another user of this computer could have taken.
When the SSH connection drops, the window loses its daemon connection as any window does (see "Losing the daemon
connection" in `docs/product/application-lifecycle.md`), and the daemon is shown **Reconnecting** on the Remote
devices page until the SSH connection is made again. The application makes it again by itself, after pauses that grow
between failed attempts, 1 second, then 2, 4, 8 and 16, up to **30 seconds**, for as long as the window is open, and as
long as a connection is held for the browser (see "Opening a remote daemon in the browser" above). Every connection
made to the daemon's loopback port meanwhile — the window's own, a terminal's, a file it loads, the browser's —
also connects over SSH again, without waiting for that pause; connections that come while an attempt is under way wait
for it, and fail with it. A connection through a forwarded port fails while a pause runs instead (see below).

**The window retries until it connects or is closed**, with no number of attempts after which it gives up, its own
pauses growing in the same way, so that an attempt it makes once the remote machine can be reached again connects.
Once the SSH connection is made again, by whichever connection, the window is told and connects to its daemon at once,
its pauses started over, so that it and the Remote devices page stop saying it is reconnecting within moments of each
other.
Its connection banner says it is reconnecting all the while, with **Try again**, which attempts at once, after an
attempt still under way has ended, starts the window's pauses over from 1 second, and shows as busy until its attempt
connects or fails.

**A connection that would meet the same answer again** — the remote machine refuses the password or the key, or
shows a host key other than the one pinned, or the private key cannot be read or needs a passphrase — is tried again only
after **5 minutes**, whatever connection asks, so that a password the machine refuses is not sent again and again (a
host may ban a computer that does so). Try again tries it at once all the same. A remote machine that cannot be
reached, or whose host name cannot be found, is not such a connection: it is tried again after the usual pause.

The owner key is read again over each new SSH connection, and whenever the window has no connection open, so a key
rotated meanwhile is followed: the window is pointed at the new key only where it changed.

**A reconnection asks nothing and reports nothing outside its window**: it signs in with what the connection was made
with, kept in memory, at the address it was made to unless the remote device has been opened again since its address was
changed (see "One window per daemon" above), and a failed attempt is tried again by itself after its pause — one that
would meet the same answer only after the long pause above, or at once on Try again. No dialog opens for it, in the
remote window or on the Remote devices page. To start over, with another password say, the owner closes the window or
chooses Disconnect, and connects again.

The ports forwarded for the window's loopback addresses (see "Loopback addresses of the remote machine" in
`docs/product/links-and-files-in-a-remote-window.md`) stay the application's meanwhile: a connection through one fails
until the SSH connection is back, and then works again with no new opening. An address opened while it is down raises
an error alert at once rather than waiting for the reconnection.

## Disconnecting and closing

**Closing a remote window disconnects it**: the loopback port and the ports forwarded for its loopback addresses are let
go and the SSH connection ended, and nothing is
asked of, or stopped on, the remote daemon, whose sessions run on. The window closes for good; which window then shows,
or whether the application goes into the background or quits, follows "Closing the window" in
`docs/product/application-lifecycle.md`.

**Disconnect**, on a remote daemon's tab in the menu bar icon's menu (see "Disconnecting" in
`docs/product/menu-bar-icon.md`), ends that daemon's connection: it closes its window, or lets go of the connection held
for the browser. It never quits the application: with no other window left on screen, the application goes into the
background where the user keeps it running there and its own daemon runs, and otherwise the main window comes back.

**Quitting the application** ends every remote connection, asking nothing about the remote daemons, and stops only the
local daemon.

## Bringing remote windows back at launch

At every quit the application remembers which remote windows were open, in the order they were opened, and whether the
main window was hidden at that moment (closed while a remote window stayed on screen). A remote window closed by the
very gesture that quits the application counts as open; one held for the browser does not count.

At the next launch they are all connected again at once, asking nothing, and each window opens where it was left. One
whose connection needs something the application cannot supply without asking — a password, a private key's text, a
passphrase, a host key to confirm — or that fails, a version mismatch included, opens no dialog and no window, and stays unconnected until the
owner connects it. One that would be asked about this computer's key goes on without it, adding nothing and leaving
the question for a connection the owner makes. A launch at login that keeps the application in the background brings
none back. None of these
connections shows the Remote devices page.

**A window not brought back for a version mismatch**, whichever side is behind, is told apart from the other failures:

- **The saved daemon is marked** on the Remote devices page as its versions not matching (see "The list of devices"
  and "A saved device" in `docs/product/remote-devices-page.md`), while no connection is held for it, until a window
  of the application shows that daemon, or the saved daemon is removed or saved with another host, SSH port or user. A
  later connection that meets a version mismatch again keeps the mark, with what it found; one that fails otherwise,
  or that holds the connection for the browser, leaves the mark as it is. The mark lasts until the application quits.
- **One system notification** names those daemons, once every connection of the launch has ended, however long after
  the main window was held hidden: it is raised whether the main window is shown or held hidden, and only where there
  is at least one such daemon still saved. Choosing it brings the main window forward with the version mismatch dialog
  (see "A version mismatch" above) of each daemon still marked then, handed to the Remote devices page as a menu's
  connection hands its questions (see "What is handed to the page" in `docs/product/remote-devices-page.md`), the
  update included where the daemon is behind and updates itself. The notification is best-effort: without the
  system's permission for notifications, nothing is shown, and the page marks the daemons all the same.
- **Connecting such a daemon** from the page or a menu is an ordinary connection, which shows the version mismatch
  dialog where the mismatch is still there.

**Where the main window was hidden at quit**, it is held hidden while the remote windows are connected, and stays hidden
once at least one of them is back, until something shows it. When none has come back within **15 seconds**, it is shown
as at any launch; a remote window that connects later still opens.
