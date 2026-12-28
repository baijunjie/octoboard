# Updating a remote daemon

The desktop application updates a remote daemon (see `docs/product/remote-daemons.md`) that updates itself, and only to
the application's own version, from two places:

- **The version mismatch dialog**, where its connection was refused because the daemon speaks an older protocol
  generation than the application (see "A version mismatch" in `docs/product/remote-daemons.md`); the application
  connects to it once it runs that version (see "From the version mismatch dialog" below).
- **Settings' Updates section of the daemon's remote window**, once connected, where the daemon runs an older release
  than the application (see "From a remote window" below).

Installing the newest release of the daemon's channel is done on the daemon's own computer, never from the application,
and nothing here updates the application.

## What the update installs

The daemon is updated to **exactly the application's own version**, so that it speaks the application's generation
afterwards; the newest release of a channel could be newer than an application that is not up to date itself, and
leave the two mismatched the other way round.

A version whose release has no build for Linux (a release may leave the Linux platform out) is not installed, and
**no other release stands in for it**: the update fails as having no build for servers (see "When the update fails" and
"When Update to fails" below). Choosing another release of the same generation would need each release's protocol
generation to be published beside its Linux build, which a release does not publish.

## From the version mismatch dialog

### When the update is offered

The update is offered only where all of these hold:

- **The daemon is of an older protocol generation** than the application. A daemon of the same generation is connected
  whatever its release version, and works with the application, so it is offered nothing. A daemon of a newer
  generation is offered nothing either: it is the application that is behind.
- **The daemon updates itself**: the server form's official Linux build, not started by a desktop application (see
  "Which daemons update themselves" in `docs/product/server-form-updates.md`), as `octoboardd address --json` reports it
  (`updates_itself`, see "Another device reaching the daemon over SSH" in `docs/product/daemon-command-line.md`). The
  daemon of another computer's desktop application is updated with that application, which cannot be driven from here;
  its mismatch dialog offers no update. Nor does that of an `octoboardd` from before the field, which cannot install a
  given version.

### Running the update

**Update daemon** runs `octoboardd update --to <the application's version> --json` on the server, as the remote user,
over an SSH connection made to the daemon as any connection is, before its generation is checked (see "Updating to a
given version over SSH" in `docs/product/daemon-command-line.md`): it does not go through the daemon's protocol, which is of another generation,
and the command runs in its own process. It downloads, checks and installs the release as the server form's own update
does, then restarts the daemon into it where the restart interrupts nothing on the server.

- **The dialog stays open and busy while it runs**, whichever of its questions started it: its buttons are unavailable
  and it cannot be left. The application waits up to **10 minutes** for the command.
- **Progress** appears as soon as the owner starts the update or confirms a restart. The bar moves without a
  percentage until the server reports a download size. The percentage covers the download alone. The dialog
  shows installation and the wait for a restart as the server reports them, then shows reconnection once the
  command succeeds. Each of these steps uses a moving bar without a percentage. Older servers may report only
  the start of the download or give no progress at all. The bar disappears on failure or while the dialog waits
  for credentials or restart confirmation. A retry starts with fresh progress.
- **A password, a pasted private key or a key's passphrase asked for meanwhile** (the connection signs in with one not
  in hand, or this computer's key is no longer accepted by the host or was added for another user) is asked for in the
  dialog a connection asks for it in (see "Connecting" in `docs/product/remote-daemons.md`), and the update goes on with
  it, from the question that started it, busy as before.
- **Once the daemon runs the version**, the connection goes on with its own steps as a connection the owner made (see
  "Connecting" in `docs/product/remote-daemons.md`), reading the daemon again, which may take up to 2 minutes while the
  restarted daemon comes up: the daemon's window opens, and the dialog closes as it does. A daemon still of another
  generation after the update is refused as any is, with the version mismatch dialog again.
- **A daemon that is no longer one the update is offered for** when the connection reads it (of the application's
  generation by then, say) is not updated: nothing is run, and the connection goes on as any does.

### A restart that would interrupt work

Where restarting the daemon into the version installed would interrupt sessions or shell terminals running on the
server, or may (the daemon cannot tell which it carries over), the command installs the version and leaves the restart
for later, and the dialog asks in its place. The question, titled as a restart of Octoboard on the remote device, says
that the version is installed on the server and that Octoboard there runs its own version until it restarts, and says what the
restart interrupts as the application's own restart confirmation does (see "Restarting" in
`docs/product/application-lifecycle.md`): the sessions it names by title, up to five, or four followed by "and N more",
those without a title counted there; each with its status glyph (its place left empty for a status the application
does not know) and its agent's mark, whose tooltip names the agent and the account the session runs under. It never
says that everything else keeps running. Where the server names nothing at all, it says it could not check what
restarting interrupts, and that sessions and terminals running on the server may be interrupted. Focus starts on the
dialog itself, not on its buttons.

- **Restart**, a destructive button, runs the update again with `--yes`: the version is already in place, so nothing is
  downloaded, and the daemon is restarted into it whatever that interrupts, as the owner confirmed. The connection
  then goes on as above.
- **Later**, the close button and Escape leave the version installed and the daemon running its own. The version
  mismatch dialog then says the version is installed and the daemon uses it once it restarts, and that until then the
  two cannot work together; its **Restart daemon** runs the update again without `--yes`, which restarts the daemon
  into the version where that interrupts nothing, and otherwise asks again.

A restart question that the application hands back after the main window's page was loaded again while the update ran
(see "Connecting from the page" in `docs/product/remote-devices-page.md`) is asked on its own, without the mismatch
dialog: Restart as above, and Later closes it.

### When the update fails

A failed update raises an error alert over the dialog, titled that Octoboard on the remote device could not be
updated; the dialog stays as it was, so that the update can be tried again.
The alert names the server, and the versions as monospace literals; what the server said is under its **Error
details**. When the application uses the command's error output for these details, it omits recognized progress
records. The daemon runs the version it did.

Failures of a known cause say what to do, and offer no report:

- **The version has no build for servers**: the daemon cannot be updated to it from here, and is to be updated on the
  server itself. The dialog no longer offers the update; a later connection offers it again.
- **Another update is under way** on the server: try again once it has finished.
- **The remote user cannot replace the daemon's `octoboardd`**: the owner of the folder it is installed in is to update
  it with the command Error details gives.
- **The download failed**, or the release's files could not be read: try again.
- **The daemon refused to restart** (an agent's CLI being updated, say): titled that Octoboard on the remote device
  could not be restarted, saying the version is installed but Octoboard there still runs its own; the daemon's reason is under Error
  details.

A restart that was made and did not bring a daemon back is titled the same, saying the version is installed but
restarting the daemon into it failed, and offers **Report issue**. Any other failure is unexpected: it says the daemon
was not updated and still runs its version, and offers **Report issue**, whose report names the command's code.

## From a remote window

### When Update to is offered

In a remote window whose daemon updates itself, Settings' Updates section offers **Update to <the application's
version>** in its Version row (see "In a remote window" in `docs/product/update-settings.md`) only where all of these
hold:

- **The application's version is newer than the daemon's**, by semantic-version precedence: the daemon is never taken
  back to an older version, nor offered the one it runs.
- **The daemon installs a version it is named**: a daemon from before it could, which would install the newest
  release of its channel instead, is offered nothing.
- **The daemon can replace its own executable**: it holds no update on offer for installing by hand (see "Downloading
  and replacing the executable" in `docs/product/server-form-updates.md`), and it has not refused this window's Update to
  for want of that since it last greeted the window (see "When Update to fails" below).
- **Nothing is under way on the daemon**: no update is installed waiting for a restart, and no download runs, but the
  one this window's own Update to started, during which the button stays, pending.
- **The application is not a prerelease while the daemon follows Stable**: a beta is offered only once the daemon's
  **Update channel** is Beta (see "Update channel" in `docs/product/update-settings.md`).

It is offered whatever the daemon's own check found, and while the daemon checks it is there but unavailable, its reason
saying that it is checking. A remote window never installs the newest release of the daemon's channel: that is done on
the daemon's computer, with `octoboardd update` (see "The `octoboardd update` command" in
`docs/product/server-form-updates.md`), which the Version row names once the daemon has found a newer version.

### Running Update to

**Update to** has the daemon install exactly the application's version, in the background, as its own update downloads,
checks and puts a release in place, the version named standing in for what its last check found (see "Downloading
and replacing the executable" in `docs/product/server-form-updates.md`, which also gives what the daemon refuses).
The daemon does it itself: closing the window, or losing its connection, does not stop it.

The Version row shows the download from the press, with the version and its progress, and the button stays pending
until it ends. A second press does nothing.

### The restart after Update to

Once the installation this window asked for succeeds, the window restarts the daemon into it by itself, through the same
check as the application's own restart after its update (see "Restarting to apply an update" in
`docs/product/in-app-updates.md`): it asks the daemon what the restart would interrupt, judged by the version installed
and its holder floor, and goes ahead where that is nothing. Where it would interrupt sessions or shell terminals, or may,
it asks first, in the application's restart confirmation (see "Restarting" in `docs/product/application-lifecycle.md`)
titled as a restart of Octoboard on the remote device:

- **Restart** restarts the daemon.
- **Later** leaves the version installed and the daemon running its own; the Version row says the version is
  installed on the daemon and takes effect after it restarts, with **Restart now**, which asks the same way.

Only the daemon restarts: the application is not relaunched, the window's page is not reloaded, and nothing unsaved in
the window is asked about or lost. The daemon makes a planned restart (see "Restarting into the update" in
`docs/product/server-form-updates.md`), which keeps every session it can carry over running; the window reconnects by
itself, trying again for up to 60 seconds after the restart was sent, and **Restart now** stays pending until the daemon
greets it again. The daemon then runs the application's version, and Update to is no longer offered.

No automatic restart follows an installation this window did not ask for, or whose end it did not see (it was closed
meanwhile), nor one held back by an update of an agent's CLI running as it ended, which does not retry when that update
ends: the Version row offers **Restart now** for any update installed on the daemon, unavailable, giving the reason,
while an update of an agent's CLI runs. A restart the daemon refuses is reported as in a browser (see "Restarting into
the update" in `docs/product/server-form-updates.md`).

### When Update to fails

Each failure opens an error alert titled "Could not install the update" in the window that pressed it; the daemon runs
the version it did.

- **The daemon cannot replace its executable** (the user it runs as may not write to its directory): the alert says so,
  naming the executable where the daemon does, and that the owner of its folder has to update it on the daemon's
  computer; it has no Error details. Nothing is downloaded, and Update to is no longer offered until the daemon greets
  the window again. Where the daemon's check had found a newer version, that version is then offered for installing by
  hand, with the install command, in the Version row.
- **Any other refusal**, made before anything is downloaded: the alert gives the daemon's sentence for it, saying that
  nothing was changed — that the version is not newer than the one the daemon runs, that it has no build for servers,
  that its release could not be looked up, or why no installation can start now.
- **The download or installation fails**: as a browser page's own installation does (see "When something fails" in
  `docs/product/server-form-updates.md`).
