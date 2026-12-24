# Signing in to remote daemons

The application signs in to a saved remote device's host over SSH itself, without running the `ssh` program. Where it
connects, as which user, and how it proves who it is are set on the daemon's form (see "The form" in
`docs/product/remote-devices-page.md`). What else a connection does is in "Connecting" in
`docs/product/remote-daemons.md`, and what each failure reports is in "What a connection asks or reports" there.

## The SSH destination

A saved daemon names a **Host**, and optionally a **User** and an **SSH port**. The host is a host name, an address, or
a name the owner's SSH configuration, `~/.ssh/config` in the home folder, defines. That configuration is read again at
every connection, whichever way the daemon signs in, and when a device whose host has this computer's key added is saved
or the key is taken back from the host (see "Changing a remote device whose key is added" and "Taking the key back" in
`docs/product/this-computers-key-on-remote-hosts.md`); the system-wide SSH configuration is not read.

- **What applies**: the `Host` blocks whose patterns match the host as the daemon names it (`*` and `?` wildcards, `!`
  for a pattern that excludes, case ignored), including the files they `Include` (a relative path is taken from
  `~/.ssh`, and may hold wildcards). `Match` blocks are ignored, and a file that cannot be read is passed over. As in
  `ssh`, the first value given for a keyword wins, except `IdentityFile`, of which every one counts.
- **What is used**: `HostName` (where `%h` stands for the host as named), `User` and `Port`, for every sign-in method;
  `IdentityFile`, `IdentityAgent` and `IdentitiesOnly`, for the automatic sign-in only (see "Automatic" below). Any
  other keyword has no effect.
- **The daemon's own values win**: a User or SSH port given on the form is used whatever the configuration says. A blank
  User takes the configuration's, and where it gives none, this computer's user name; a blank SSH port takes the
  configuration's, and where it gives none, 22.
- **A host reached through a proxy is not connected to**: where the configuration's first `ProxyJump` or
  `ProxyCommand` for the host names a proxy, the connection ends at once with an alert, titled that the application
  cannot connect through a proxy, rather than reaching the host directly, which could be another machine. Either
  keyword set to `none` means a direct connection.
- **No user to sign in as**: where the User is blank, the configuration gives none and this computer's user name is
  not known, the connection ends at once with an alert saying so, asking for the User field to be filled in.

### Which user a saved daemon signs in as

A saved daemon signs in as its own User, or, where that is blank, as the user its destination resolves to above.
Wherever the application names the user a saved daemon signs in as — the question about adding this computer's key and
the dialog asking for a password or a private key — it names that user. Where no user resolves, the dialog asking for a
password or a private key names the daemon alone. What names a key already added — the line of the device's This
computer's key card, the question before a save removes the key, and the alerts and the clean-up that name a key left on
a host — names the user and host where the key last signed in instead (see "Changing a remote device whose key is added"
in `docs/product/this-computers-key-on-remote-hosts.md`). The device's page header shows the destination as saved, a
blank User or SSH port left out (see "A saved device" in `docs/product/remote-devices-page.md`).

## Sign-in methods

A saved daemon signs in in one of four ways, chosen under **Sign-in** on the form: **Automatic**, what a new saved
daemon starts with, **Password**, **Private key file** and **Private key text**. Once this computer's key has been added
for it, it signs in with that key instead, unless its destination has come to resolve to another user, and the form
shows no choice until the key is turned off (see `docs/product/this-computers-key-on-remote-hosts.md`). A new one can
also make its first sign-in with the key of another saved device (see "Starting from another device's key" there).
Nothing the owner types or pastes to sign in — a password, a passphrase, a private key — is ever saved: it is kept in
memory for that connection and its reconnections only.

Signing in has its own time limit of 20 seconds, after the host has been reached; for an automatic sign-in it applies
to each step instead, the SSH agent's signing having a limit of its own (below). A sign-in that does not finish in time
is reported as a host that does not answer.

### Automatic

**Automatic** signs in as the `ssh` command does, and asks for nothing: it offers the keys of the owner's SSH agent,
then key files, until the host accepts one.

1. **The SSH agent's keys.** The agent is the one `IdentityAgent` names in the configuration: with none named, or
   `SSH_AUTH_SOCK`, the one the `SSH_AUTH_SOCK` environment variable names, and on Windows, where that names none,
   Windows' OpenSSH agent (the named pipe `\\.\pipe\openssh-ssh-agent`); with `none`, no agent; with `$NAME`, the one
   at the path that environment variable holds (none where it is not set); otherwise the socket or pipe at the path
   given, a leading `~` standing for the home folder. Each key and certificate the agent holds is offered in turn;
   where `IdentitiesOnly` is set, only those the key files below name (by the file itself where it is a public key,
   else its `.pub` file, else the public half of a private key that needs no passphrase). An agent that cannot be
   reached, or does not list its keys, is passed over. **The agent may take up to 120 seconds to sign**, since it may
   ask the owner to approve the key's use (a password manager's prompt, a fingerprint); an agent that does not answer
   in that time ends the sign-in as refused, with nothing more offered.
2. **The key files**: the ones the configuration's `IdentityFile` lines name, in order, or, only where it names none,
   `~/.ssh/id_rsa`, `~/.ssh/id_ecdsa` and `~/.ssh/id_ed25519`. A file that is not there is passed over, one that needs
   a passphrase is skipped (its key signs in only through the agent), and one that cannot be read is noted. A key the
   agent has already offered is not offered again from its file.

A host that accepts none of them refuses the sign-in, as does one that ends the connection while keys are being
offered (as hosts do after too many attempts). The refusal's Error details say what was offered: whether an agent was
found and how many keys it offered, and the key files tried, skipped as needing a passphrase, and unreadable. This
computer's key is never offered for a daemon that signs in automatically.

### Password

The remote user's password is asked for at each connection, before anything is sent (see "Connecting" in
`docs/product/remote-daemons.md`), and answers a keyboard-interactive login too where the host asks for one. After a
sign-in with it, the owner may be asked whether to add this computer's key (see "Asking before the key is added" in
`docs/product/this-computers-key-on-remote-hosts.md`).

### Private key file

A private key file on this computer, for a key the automatic sign-in does not find. Its path is typed, a leading `~`
standing for the home folder, or chosen with **Browse** (see "The form" in `docs/product/remote-devices-page.md`); left
blank, it is `~/.ssh/id_ed25519`. The file is read before anything is sent to the host, and its passphrase, where it
has one, is asked for at each connection. The key is one the host already accepts, so this computer's key is never
offered for such a daemon.

### Private key text

A private key that exists only as text — in a note or a password manager, say — pasted at each connection, in a dialog
of its own (see "What a connection asks or reports" in `docs/product/remote-daemons.md`). The text is never saved —
not with the saved daemons, not in the credential store, not on disk — and never written to a log, nor repeated in
an alert's Error details. Lines indented, or ended as on another system, as a note may hold them, are read all the
same. Where the key has a passphrase, it is asked for next. After a sign-in with it, the owner may be asked whether to
add this computer's key (see "Asking before the key is added" in `docs/product/this-computers-key-on-remote-hosts.md`).
