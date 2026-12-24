# This computer's key on remote hosts

**The application can sign in to a saved remote device with a key of this computer's own** (what a remote device is and
what is saved of one are in `docs/product/remote-daemons.md`), so later connections sign in without asking for a
password or a private key. It is offered only to a saved daemon that signs in with **Password** or **Private key text**
(see `docs/product/signing-in-to-remote-daemons.md`): never to one that signs in **Automatic**ally, which asks for
nothing, nor with a **Private key file**, a key the host already accepts. It is added to the remote host only where the
owner agrees to it, the device's page shows whether it is there (see "This computer's key" in
`docs/product/remote-devices-page.md`), and it is taken back from the host and from this computer when the owner turns
it off, removes the saved daemon, or agrees to that for a change the key cannot serve (see "Changing a remote device
whose key is added" below). Adding and removing this key's line is the only change the application makes to a remote
host's files.

- The key is an Ed25519 key pair made for that saved daemon. The private key is kept in the system's credential store —
  the login keychain on macOS, the Credential Manager on Windows — and never leaves the computer; only the public key is
  sent. Nothing else of the remote devices is kept there.
- Its line is the public key, marked `Octoboard on <this computer's name>`, so it can be told apart there. It goes in
  the remote user's authorized keys: `~/.ssh/authorized_keys` on a Linux or macOS host; on a Windows host the file that
  user's login reads, for an administrator `%ProgramData%\ssh\administrators_authorized_keys`, and for any other user
  `~\.ssh\authorized_keys`.

A saved daemon's key is in one of three states, which the interface words in terms of adding the key; below, a key
that is added is also called installed:

- **Added**: its line is on the host, and the saved daemon signs in with it.
- **Not added, asked for at the next connection**: what a new saved daemon starts as, and what turning the key on
  leads to.
- **Off**: the owner said no when asked, or turned it off. Nothing is added and nothing is asked until it is turned
  on again.

## Asking before the key is added

After a sign-in with the remote user's password or a pasted private key, once the daemon has been reached and read, a
saved daemon whose key is neither installed nor off adds nothing: the connection ends with a question, shown as any
question of a connection is (see "What a connection asks or reports" in `docs/product/remote-daemons.md`), and nothing
has been written on the host. The question, **Turn on quick sign-in?**, says in two sentences what the answer does:
a key of this computer's own is added to the named daemon so the next connection does not ask for the password again
(or, for a daemon that signs in with pasted private key text, does not ask for it to be pasted again); its public key
goes to the server, its private key stays in the system's credential store, and it can be turned off at any time on the
daemon's page. **Learn more**, folded until opened, holds the details; opening or closing it answers nothing:

- what is added and where: one line, this computer's public key, with its mark shown as a monospace literal (the text
  the owner would look for in the file), in the file for that user on that host — `~/.ssh/authorized_keys` on a Linux
  or macOS host, and on a Windows host the full path of the file that user's login reads, which the host is asked for
  without anything being written — and nothing else in the file changed;
- that removing the remote device or turning its key off removes the line from the server and the private key from
  this computer;
- that without it connections keep signing in as they do, the question is not asked again, and the key can be turned on
  later on the daemon's page.

**Add key** and **Do not add** each connect again with that answer, without asking for anything already given; the
close button ends the connection with nothing installed, and the next connection asks again. That holds for the
question that follows a key the host stopped accepting too (see "Installing the key" below): closing it ends a
connection the owner had already signed in to with the password, and connecting again asks for the password and then
the question again. The question comes after
the seconds a connection takes, so it opens with focus on the dialog itself rather than on Add key (see "Where keyboard
focus starts in a confirmation" in `docs/product/dialogs.md`).

- **Add key** installs the key, and the connection goes on (see "Installing the key" below).
- **Do not add** installs nothing, and the connection goes on with what the owner signed in with. The answer is
  remembered for that saved daemon, whose key is off from then on. It is noted before anything else — before the host
  is spoken to again, and even where a window already shows that daemon — so it stands even where that reconnection
  fails, and noting it changes nothing else. Where this computer still holds a key for it (one the host stopped
  accepting, say), a connection takes that key back: its line is taken out of the host's file where it is still there,
  and the private key is removed from the credential store. A saved daemon whose key is installed goes on being shown
  as installed until then, and signs in as it did before the key afterwards (see "The way it signed in before" below).
  The connection made with the answer does it; where that connection fails, the next sign-in with the password or the
  pasted private key does it, asking nothing.
- **A host that cannot say which file its keys are in** (a Windows host that does not answer the request for it) is not
  asked about: the connection goes on with what the owner signed in with, and the next one asks again.

Connections made at launch ask nothing about the key and add none (see "Bringing remote windows back at launch" in
`docs/product/remote-daemons.md`), nor does the reconnection of a window (see "A dropped connection" there). A
connection asked for from a menu hands the question to the Remote devices page, as any of its questions (see "What is
handed to the page" in `docs/product/remote-devices-page.md`).

## Installing the key

- The line is appended as `ssh-copy-id` does: the file and, on a Linux or macOS host, `~/.ssh` are created private
  where they do not exist, the lines already there are left as they are, and nothing is added where the key is already
  there. On a Windows host, an administrator's file created here is given the access rights the SSH server requires
  (Administrators and SYSTEM only); an existing file's access rights are left as they are.
- The key is used only once a connection made with it has been accepted; the saved daemon then signs in with it, and
  keeps the file and the mark of its line, the way it signed in before (see "The way it signed in before" below), and
  where the key signed in: the host, port, user and host key. Each later sign-in with the key somewhere else updates
  that place.
- **A key pair is never taken over from an earlier key**: adding the key to a saved daemon that does not sign in with it
  makes a new one, even where the credential store still holds the private key of an earlier one it did not remove (see
  "Taking the key back" below), which the new one replaces. Only a key added again for a saved daemon still shown as
  having it, one the host stopped accepting, is the same key.
- **An install that fails leaves nothing behind**: a key the host does not accept is taken out of its file again, and
  a key pair made for that attempt is removed from the credential store. A key installed for a saved daemon that can
  no longer record it — one removed or pointed elsewhere meanwhile, or whose saved remote devices cannot be written —
  is taken back at once, over the connection still open. Either way the window opens all the same, and the next
  connection asks again.
- **A key the host no longer accepts** (its line was removed there): a connection already open lasts until it drops.
  The next connection reports that the server no longer accepts this computer's key and asks for what the saved daemon
  signed in with before the key: the password, or the private key to paste (and its passphrase, where it has one), with
  the dialog saying so in those words; once signed in, the owner is asked about the key again, as at a first
  connection, and a key added again keeps the way the first one recorded. A saved daemon whose private key this
  computer no longer holds asks for the password or the private key in the same way, and then about the key.

## The way it signed in before

A saved daemon whose key is added keeps how it signed in before the key: **Password** or **Private key text**. Only
the method is kept, never the password or the key's text. It is what a sign-in is asked for where the key is refused
or lost, and what the saved daemon goes back to where the key is turned off, where the owner says no to a key that is
still installed, and where a save gives the key up without choosing another way (see "Changing a remote device whose key
is added" below). A saved daemon whose key an earlier version added has nothing kept, and goes back to a password. A
save that keeps the key keeps it; it is dropped as soon as the saved daemon no longer signs in with the key.

## Turning the key off and on

The device's page turns the key off or on (see "This computer's key" in `docs/product/remote-devices-page.md`).

- **Off, where the key is installed**: the key is taken back (see "Taking the key back" below) and the saved daemon is
  kept. It then signs in as it did before the key, a password or a pasted private key asked for at its next
  connection, unless the owner chooses another way to sign in on the form, and it is not asked about the key.
- **A window already open on a daemon whose key was taken back** — turned off, the saved daemon removed, or saved with a
  change the key cannot serve — keeps its connection until it drops. After that its reconnections are refused: a
  reconnection signs in with what the connection was made with, the key that is gone, and asks nothing (see "A dropped
  connection" in `docs/product/remote-daemons.md`). The way back is to close the window, or choose Disconnect, and
  connect again where the daemon is still saved, which signs in as it does without the key.
- **Off, where nothing is installed**: nothing changes on the host; the answer is only remembered.
- **On**: installs nothing by itself; the next connection asks before adding the key.

## Changing a remote device whose key is added

The key belongs to one account on one server: the user it signs in as, and the host key pinned for the saved daemon.
Whether a save keeps it depends on those, not on the address.

**Another host or port for the same user and the same pinned host key keeps the key**, its line on the server and the
pinned fingerprint. The save asks nothing and contacts no host. The user compared is the one each destination signs in
as (see "Which user a saved daemon signs in as" in `docs/product/signing-in-to-remote-daemons.md`), so a blank User, a
host alias, or a User typed out that is the one the SSH configuration gave all count as the user they stand for. The
next connection checks the new address's host key against the pinned fingerprint before anything is offered to it: a
host with another key is refused, and one with the same key is signed in to with the key.

**The application remembers where the key last signed in**, and goes on doing so until the key has signed in at the new
address. Until then the device's page shows that place as where the key is added, and taking the key back goes there
first (see "Taking the key back" below), so an address saved by mistake does not lose the way to the line.

**A save the key cannot serve asks first**, in a destructive confirmation titled **Remove this computer's key**, and
nothing has been changed until it is answered. That is a save:

- that signs in as **another user**, or as one that cannot be told;
- that is no longer held to **the host key** the key was added under: the pinned fingerprint cleared or replaced, or
  the host, port or user changed with none pinned;
- with **another way to sign in**. The form offers none while the key is added, so this is one chosen on the form before
  the key was added, and saved after.

The confirmation names, as `user@host`, where the key is removed from, and says that its line is taken out of the
server's authorized keys and its private key removed from this computer, and which of these reasons it is. For another
user or host key it also says that later connections ask for the password, or to paste the private key (see "The way it
signed in before" above), and that the key is kept by cancelling and adding a new remote device instead. Its confirm
button is **Remove and save**.

- **Cancel** changes nothing, on the server or here, and keeps the form as it was edited.
- **Remove and save** saves the device first, then removes the private key from the credential store, then takes the
  line off the server. A save that fails leaves the key as it was. The key is not turned off by this: where the device
  then signs in with a password or pasted private key text, its next connection asks about adding the key.
- **Where the device was changed meanwhile**, what was agreed to no longer counts: the save asks again, with what then
  holds.
- **Where the application quits after the save and before the line is taken out**, the line stays on the server and
  nothing mentions it afterwards; its private key is already gone from this computer, so the application cannot sign in
  with it.

**A changed SSH configuration can lead a device nobody edited to another user.** The key is then neither offered nor
touched, there or where it was added. A connection asks for what the device signed in with before the key, the password
or the private key to paste, the dialog naming the user the connection resolved to, and saying for which `user@host` the
key was added and that connections to the device now sign in as another user. Signing in that way asks nothing about the
key, which stays shown as added. Once the configuration gives the earlier user again, the key signs in again.

## Taking the key back

The key is taken back when the saved daemon is removed, when its key is turned off, when the owner agrees to a save it
cannot serve (see "Changing a remote device whose key is added" above), and with every other one before uninstalling
(see "Taking every key back at once" below). Taking it back:

- connects with the key itself to where it last signed in, as that user, the host resolved by the SSH configuration (see
  "The SSH destination" in `docs/product/signing-in-to-remote-daemons.md`). Where it cannot sign in there and the saved
  daemon has been given another address since, it tries that address, only where it is the same user and pinned host
  key. Both are held to that host key;
- takes out exactly the line that carries this key, keeping every byte of every other line: lines in another encoding,
  with a NUL or with CRLF endings stay as they were, a last line with no line ending keeps having none, and a byte order
  mark stays. The file is rewritten in place, never replaced: on a Linux or macOS host it stays the same file with its
  owner, permissions and links, and on a Windows host it keeps its access rights; it stays, empty, where that line was
  its only one. Nothing of the application's is left on the host;
- removes the private key from the credential store: after the line, or, for a save, before it (see "Changing a remote
  device whose key is added" above).

Removing a saved daemon, saving it and turning its key off wait for a connection being made to that daemon to end,
and a connection asked for meanwhile waits for them, so a key being installed is recorded before the daemon is removed,
changed or its key turned off, and is not missed by it.

**A host that cannot be reached, that refuses the key, or whose file does not hold the line** — the host reads its
keys from another file, or the line was moved — and a key this computer no longer holds, do not hold up the removal,
the save or the switch: it goes on, and the private key is removed all the same. The line is never reported as
removed. The application cannot tell these cases apart for certain, so an error alert, **Could not remove this
computer's key from the server**, says only that this computer's key could not be removed from the host, so the line
with its mark (shown as a monospace literal) may still be in the file for the user there — in the user's authorized
keys, where the application does not know the file — and that, if it is, the owner deletes it on the server to remove
the key. It adds that the private key was removed from this computer only where it was. What the host said is under
its Error details.

**A credential store that does not remove the private key** (a locked keychain, say) does not hold them up either. A
second error alert, **Could not remove this computer's private key**, says the credential store did not remove the
private key kept for the user on the host, and names its item — its service and account — for the owner to remove it
there; what the store said is under its Error details. It comes on its own, or after the first. A private key left that
way is not used again: adding the key later makes a new one (see "Installing the key" above). The store is asked again
to remove it when the saved daemon is given another host, port or user, has its key turned off, or is removed.

**A rewrite of the host's file cut short** — the write failed and the file's content could not be put back — may leave
the user's authorized keys incomplete, which does not hold the removal, the save or the switch up either, and the
private key is removed all the same. Instead of the first alert, an error alert titled as the server's authorized keys
possibly being incomplete says that removing this computer's key from the host was cut short while the user's
authorized keys were being rewritten, so keys may be missing from them; it names the copy of their earlier content the
host keeps, to restore the file from, since until then the keys it held may not sign in. What the host said is under
its Error details.

The host and user these alerts, and the clean-up before uninstalling, name are where the key last signed in, which is
not the saved daemon's present address until the key has signed in there.

A key an earlier version of the application installed — a saved daemon that signs in with this computer's key but holds
no record of the file and the mark — counts as installed and is kept and taken back in the same way. Until it next signs
in, where it last did so is taken to be the saved daemon's own destination. Where such a key is left on its host, the
alert names the mark this computer gives its keys and the user's authorized keys, without a file.

## Taking every key back at once

The application can take back every installed key in one go, speaking to the hosts side by side, so that one that
does not answer holds up no other. It acts on the saved daemons whose key is installed: it takes each key back and
turns that daemon's key off. It also acts on a saved daemon that no longer signs in with the key but whose private key
the credential store still holds, because the store did not remove it when the key was taken back: it removes that
private key, and changes nothing on the host or in the saved daemon. It reports, for each saved daemon it acted on,
what became of its line and its private key (as above). Any other saved daemon is left as it was: one never asked is
still asked at its next connection. It is reached only through **Remove all** in the clean-up before uninstalling, in
the main window's Settings, whose confirmation lists a private key left that way as an item of its own, marked as the
private key only, and whose result shows, under each key not removed, what became of it (see `docs/product/clean-up-before-uninstalling.md`).
The Windows uninstaller's clean-up takes every key back the same way, with nothing listed first, and names what stays
at its end ("The Windows uninstaller's clean-up" there).
