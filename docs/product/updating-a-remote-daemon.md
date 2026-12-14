# Updating a remote daemon

The desktop application updates a remote daemon (see `docs/product/remote-daemons.md`) in one case only: its connection
was refused because the daemon speaks an older protocol generation than the application, and the daemon updates itself.
The version mismatch dialog then offers to update it to the application's own version (see "A version mismatch" in
`docs/product/remote-daemons.md`), and the application connects to it once it runs that version. Nothing else in the
application updates a remote daemon, and nothing here updates the application.

## When the update is offered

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

Offering it nowhere else is what keeps the owner from restarting the daemon a window is connected through, possibly
into a generation the application cannot speak, and keeps the action apart from the application's own update: a remote
window has no update actions (see "No updates in a remote window" in `docs/product/remote-daemons.md`).

## What the update installs

The daemon is updated to **exactly the application's own version**, so that it speaks the application's generation
afterwards; the newest release of a channel could be newer than an application that is not up to date itself, and
leave the two mismatched the other way round.

A version whose release has no build for Linux (a release may leave the Linux platform out) is not installed, and
**no other release stands in for it**: the update fails as having no build for servers (below), and the dialog offers
no update any more. Choosing another release of the same generation would need each release's protocol generation to
be published beside its Linux build, which a release does not publish.

## Running the update

**Update daemon** runs `octoboardd update --to <the application's version> --json` on the server, as the remote user,
over an SSH connection made to the daemon as any connection is, before its generation is checked (see "Updating to a
given version over SSH" in `docs/product/daemon-command-line.md`): it does not go through the daemon's protocol, which is of another generation,
and the command runs in its own process. It downloads, checks and installs the release as the server form's own update
does, then restarts the daemon into it where the restart interrupts nothing on the server.

- **The dialog stays open and busy while it runs**, whichever of its questions started it: its buttons are unavailable
  and it cannot be left. The application waits up to **10 minutes** for the command.
- **A password, a pasted private key or a key's passphrase asked for meanwhile** (the connection signs in with one not
  in hand, or the host no longer accepts this computer's key) is asked for in the dialog a connection asks for it in
  (see "Connecting" in `docs/product/remote-daemons.md`), and the update goes on with it, from the question that
  started it, busy as before.
- **Once the daemon runs the version**, the connection goes on with its own steps as a connection the owner made (see
  "Connecting" in `docs/product/remote-daemons.md`), reading the daemon again, which may take up to 2 minutes while the
  restarted daemon comes up: the daemon's window opens, and the dialog closes as it does. A daemon still of another
  generation after the update is refused as any is, with the version mismatch dialog again.
- **A daemon that is no longer one the update is offered for** when the connection reads it (of the application's
  generation by then, say) is not updated: nothing is run, and the connection goes on as any does.

## A restart that would interrupt work

Where restarting the daemon into the version installed would interrupt sessions or shell terminals running on the
server, or may (the daemon cannot tell which it carries over), the command installs the version and leaves the restart
for later, and the dialog asks in its place. The question, titled as a restart of the remote daemon, says that the
version is installed on the server and that its daemon runs its own version until it restarts, and says what the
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

## When the update fails

A failed update raises an error alert over the dialog, which stays as it was, so that the update can be tried again.
The alert names the server, and the versions as monospace literals; what the server said is under its **Error
details**. The daemon runs the version it did.

Failures of a known cause say what to do, and offer no report:

- **The version has no build for servers**: the daemon cannot be updated to it from here, and is to be updated on the
  server itself. The dialog no longer offers the update; a later connection offers it again.
- **Another update is under way** on the server: try again once it has finished.
- **The remote user cannot replace the daemon's `octoboardd`**: the owner of the folder it is installed in is to update
  it with the command Error details gives.
- **The download failed**, or the release's files could not be read: try again.
- **The daemon refused to restart** (an agent's CLI being updated, say): titled that the remote daemon could not be
  restarted, saying the version is installed but the daemon still runs its own; the daemon's reason is under Error
  details.

A restart that was made and did not bring a daemon back is titled the same, saying the version is installed but
restarting the daemon into it failed, and offers **Report issue**. Any other failure is unexpected: it says the daemon
was not updated and still runs its version, and offers **Report issue**, whose report names the command's code.
