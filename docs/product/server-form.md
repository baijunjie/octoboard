# The server form

Octoboard comes in two forms. This document describes the **server form**: the daemon alone, on a Linux server
without a display, reached over SSH from a desktop application or a browser on another machine. What it runs on, and how it is
published, installed and upgraded, is in `docs/product/installing-the-server-form.md`; how it updates itself, in
`docs/product/server-form-updates.md`. The daemon's command line, which also acts on the desktop application's daemon
within the limits each command states, is in `docs/product/daemon-command-line.md`; the planned restart and planned
stop, which the desktop form's restart into an update and a crash of the application also rely on, are in
`docs/product/planned-restart-and-planned-stop.md`. The desktop form, and what the server form changes in starting up,
quitting and crashes, are in `docs/product/application-lifecycle.md`; who can reach the daemon, and how another machine
reaches it over SSH, is in `docs/product/who-can-reach-the-daemon.md`.

## The daemon on its own

In the server form there is no application: the daemon is the whole of Octoboard on the server, and its lifetime is
for whoever runs the server to manage. What follows is what the daemon does when no application started it, whether
started by hand, by `octoboardd start` or by a service manager.

- **Starting and stopping are the administrator's.** Nothing starts the daemon but the person or the service manager
  told to, and nothing stops it but a termination signal — `SIGTERM`; `SIGINT`, which `Ctrl+C` in the terminal it was
  started from sends; or `SIGHUP`, which that terminal sends as it closes — except where the daemon was started with
  `SIGHUP` ignored, as `nohup octoboardd … &` starts it, when the end of the terminal or SSH session it was started from
  leaves it running (the processes it starts still get `SIGHUP`'s default action). The daemon answers any of them
  exactly as the desktop form's quit does once confirmed (see "Quitting" in `docs/product/application-lifecycle.md`): every session's
  process is ended and every one of those sessions is left *interrupted*, never archived, every shell terminal ends, and
  nobody is asked first; it then exits with status 0. On Windows, which has no signals, the same stop follows `Ctrl+C`
  or `Ctrl+Break` in the console window the daemon was started in, and closing that window; after a close, Windows ends
  the daemon a few seconds later whatever it is doing, so the stop has those seconds; `octoboardd stop` asks for it
  there through the daemon's loopback address (see "Running in the background from the command line" in
  `docs/product/daemon-command-line.md`). A sign-out or a shutdown is not among these: Windows ends the daemon without
  telling it, as "Crashes and forced termination" in `docs/product/application-lifecycle.md` describes. Besides those, a planned restart or a planned stop, asked for on
  purpose, stops it, and is the one stop that leaves the sessions running (see
  `docs/product/planned-restart-and-planned-stop.md`). Started without an application to follow, the daemon runs until
  it is stopped; exiting with the application is a watch the desktop form asks for and the server form never does.
  Nothing in the daemon starts it again when it dies: that is the desktop application's (see "Starting up" in
  `docs/product/application-lifecycle.md`), or a service manager's (see "Running as a systemd user service" below). The
  command line can start it in the background, stop it, restart it, say where it listens and print the address to open
  it at with its key (see "Running in the background from the command line" in `docs/product/daemon-command-line.md`).
- **A browser is not the application.** Closing a tab, or every tab, ends nothing: the daemon, every session and its
  agent process, and every shell terminal keep running. A session taken over from another build can later be
  interrupted when idle (see "Holders of other builds" in `docs/product/process-holders.md`). There is no
  quit gesture in a browser, no confirmation, and no background switch (see "Closing the window" in
  `docs/product/application-lifecycle.md`).
- **A planned restart can preserve running sessions.** A regular stop interrupts every session and ends every shell
  terminal. A planned restart (`octoboardd restart`) lets the next daemon take over the sessions and shell terminals
  running in compatible process holders, with their screens (see "Holders of other builds" and "When holders cannot be
  set up" in `docs/product/process-holders.md`, and
  `docs/product/planned-restart-and-planned-stop.md`). A daemon that goes down without stopping — killed outright, say —
  leaves its sessions and shell terminals running in their process holders for the next start to take over too, as
  "Crashes and forced termination" in `docs/product/application-lifecycle.md` describes, their screens rebuilt rather
  than kept.
- **One daemon per data directory, and the data directory is the owner's.** The lock in "Starting up" in
  `docs/product/application-lifecycle.md` is per `~/.octoboard`, so per Unix user on the server; the daemon's workspaces,
  projects and sessions are that user's, and its agents are launched under that user's own agent accounts, with that
  user's logins and keys — every client of the daemon acts as that user.

## The UI the daemon serves

**A server build of the daemon carries the UI inside its binary**, so that one file is the whole of Octoboard on the
server. It serves the UI and its protocol on the browser socket and, when enabled, the browser port (see "The browser
socket" and "Browser access" below).
Opening the address `octoboardd address` prints, through the SSH forward it prints with it, loads the full UI, which
finds the daemon at the address it was loaded from and takes the key from that address. On hosts with these sockets,
the daemon's own TCP port serves no UI. The daemon the desktop application bundles carries the UI as well, and serves
it
the same way, on its socket while its remote access is on and at its browser port while its browser access is on (see "Remote access to the desktop application's daemon" in
`docs/product/who-can-reach-the-daemon.md`); its TCP port serves none, on any system. The application's own windows
load the UI the application itself bundles. The UI's files are kept compressed inside the daemon, and sent so.

**Who may load it.** The UI's files are the published application and hold nothing secret, and a page's requests for
its scripts, stylesheets and fonts carry no key, so reading them needs no key: the page itself at `/`, and each other
file of the UI at its exact path, read (`GET` or `HEAD`) only. They still pass the check on where a request comes
from, and a page of another site, or a request naming the daemon by anything but a loopback address, is refused with
`403` (see `docs/product/who-can-reach-the-daemon.md`). Everything else needs the key: every request of the protocol,
any other path and any other method is refused with `401` without it. No other path gives the page, so an address with
any path but `/` does not open the UI; given the key, such a path is answered `404`. On the TCP port of a daemon that
serves the browser on its socket, where no file is served and the owner key is refused, a `401` says that a browser
reaches this daemon through its own socket, or its browser port where `octoboardd browser on` opened one, not this
port, and to run `octoboardd address` on the server for the SSH forward to use.

**What a browser keeps of it.** Every file is sent so that the browser sends no referrer from it and shows it in no
frame of another page. The page itself is never stored: it is fetched afresh on every load, a reload after an update
included, and no copy of it is kept on disk under its address, which carries the key. The files the build names after
a hash of their contents are kept for good; every other file is checked again on every load.

**In the browser.** The page comes from `127.0.0.1` through the forward, which a browser treats as a secure context, so
copying to the clipboard works and the browser's notifications are available, a session's raised hand among them once
the browser has allowed them (see `docs/product/notification-settings.md`). Workspaces, projects and their sessions
work as in the desktop application, every path, directory and account being the server's: Browse uses the application's
directory browser, which lists the server's directories (see "Browsing directories" in `docs/product/projects.md`).
Nothing is opened on the server's screen: the file manager, a file's default application and the system terminal are
not offered (see `docs/product/actions-that-open-on-the-daemons-machine.md`). What else only the desktop application
provides is absent, as each feature's own doc says.

**How long an address keeps opening the daemon.** The key in the address `octoboardd address` prints is the owner
key wherever the daemon holds one (see "The owner key" in `docs/product/who-can-reach-the-daemon.md`), and it stays the
same across a fresh start, a planned restart and a service manager's restart of the daemon, until the owner rotates it
by hand with `octoboardd address --rotate`; so a bookmarked address keeps opening the daemon, and a page open on it
reconnects after any of them as after any dropped connection. A page holds the key it was opened with: once the owner
key is rotated, a page already open with the old one is disconnected at once and refused from then on (see "The owner
key" in `docs/product/who-can-reach-the-daemon.md`). An address that carries a launch key instead — the one `address`
prints when `owner.key` holds no key it can use — stops opening the daemon once any daemon other than a next one it
started itself has taken its place.

**A page whose key the daemon refuses.** Each time the connection of a page the daemon served is lost, or an attempt
to connect fails, the page asks the daemon whether it still accepts the page's key (`GET /key-check`), allowing it
**5 seconds** to answer. Only an answer that the key is refused changes anything: the page then stops reconnecting for
good, with no Retry, and the whole window shows the screen for an address that does not open the daemon, saying that
this address no longer opens the daemon, that its key has changed, and to run `octoboardd address` on the server and
open the address it prints (see "The window chrome and the content panel" in `docs/product/window-layout.md`). Nothing
the page had shown stays. Reloading the page meets the same refusal; the way back is the address `address` prints. Any
other outcome — the key accepted, no answer, a daemon of an earlier build that has no such check — leaves the page
losing its connection as any other does: the connection banner and its Retry (see "Losing the daemon connection" in
`docs/product/application-lifecycle.md`), and its open terminals reconnecting (see "Reconnecting" in
`docs/product/conversation-view-reconnecting-and-loading.md`). A page opened at the daemon's address with no key in it
shows the same screen at once, saying instead that this address does not open the daemon because it carries no key.

## The browser socket

**Which daemon serves the browser, and where.** A daemon that runs without the desktop application, whose build carries
the UI (the server builds), on a host that has Unix-domain sockets (Linux and macOS; Windows has none the daemon uses),
serves the browser on a socket in its data directory, `~/.octoboard/browser.sock`, and not on its TCP port. So does the
desktop application's daemon on macOS while its remote access is on, opening and closing the socket as the setting
turns, under the conditions below, and apart from the browser port it serves while its browser access is on, which opens
and closes with its own setting (on Windows only that port serves a browser, see "Remote access to the desktop application's daemon" in
`docs/product/who-can-reach-the-daemon.md`). The server form has a browser port too, off until it is turned on (see
"Browser access" below); the socket stays open either way. Both the socket and the optional browser port serve the UI
and accept either the owner key or the launch key (see "The owner key" in `docs/product/who-can-reach-the-daemon.md`).
The daemon's own TCP port keeps listening on loopback for everything else that reaches the daemon — its
command line, the agents' helpers, the MCP bridge — and takes the launch key alone. Why the browser is kept off the port
is under "Other users of the same machine" in `docs/product/who-can-reach-the-daemon.md`.

**When it opens the socket.** As it starts, the daemon opens the socket only once it has found that nobody else could
reach it or put another in its place: the data directory is a directory its user owns with no permission for anyone
else, and every directory above it, along the path as given and along the path its links resolve to, is owned by that
user or by the superuser and writable by nobody else unless it is sticky (as `/tmp` is). The daemon closes its own data
directory to others as it starts (see `docs/product/files-octoboard-owns.md`), so what fails this is a data directory
another user owns, or a directory above it that another user owns or may write to — a home directory with mode 0775,
say, which has to be made writable by its owner alone. A socket file a daemon that is gone left at the path is replaced;
anything else there (a regular file, a symlink, a directory) is left as it is and fails the opening, as does a path
longer than the system allows a socket's to be (about 100 bytes). Where the socket is not opened, the daemon logs a
warning saying why, holds no owner key and serves no browser, and runs on for everything else; `octoboardd address` then
says it serves no browser. The socket is readable and writable by its user alone (mode 0600), and is never removed at
stop, since the next daemon may already be listening on it.

**Forwarding it.** The owner forwards the socket to a port on their own machine and opens the address there:

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:<port>:<socket path> <user>@<server>
```

then `http://127.0.0.1:<port>/?key=<owner key>` in a browser on that machine. `octoboardd address` prints both, with
the default local port, 3369, the socket's real path and the user's login name when available, leaving `<server>` to
the owner. If the browser port is open, it prints a TCP forward instead (see
"Running in the background from the command line" in `docs/product/daemon-command-line.md`). Any free local port does:
the daemon checks only that the address names a loopback host, which the forward keeps as the browser sent it, not
which port. Two parts of the command keep the browser's key from reaching another user of the owner's own machine, and
are not to be dropped: `ExitOnForwardFailure=yes` makes `ssh` stop, rather than run on, when the local port is already
held by someone else, whom the browser would otherwise reach with the key; and the bind address `127.0.0.1` makes
`ssh` bind that one address, since without one OpenSSH binds both `127.0.0.1` and `::1` and counts the forward made
when either succeeds, so a `127.0.0.1` port someone else holds would not stop it.

The forward needs OpenSSH 6.7 or later, which can forward to a Unix-domain socket, and an SSH server that allows it:
OpenSSH's `AllowStreamLocalForwarding`, on by default, and not turned off by `DisableForwarding yes` or by `restrict`
or `no-port-forwarding` on the key's line in `authorized_keys`. An SSH client that cannot forward a local port to a
Unix-domain socket on the server requires another route, such as the optional browser port (see "Browser access"
below). Another user of the server can neither connect
to the socket nor forward it through an SSH login of their own (the server opens it as that user, and the forward
fails), nor move the data directory out of the way.

**A browser on the server itself** has no use for the socket, which it cannot open: it opens the address at the
browser port once browser access is on (see "Browser access" below), or, with it off, forwards the socket the same way
through an SSH login to the server itself (`<user>@localhost`) to a local port, 3370 say, and opens
`http://127.0.0.1:3370/?key=<owner key>`.

## Browser access

**The browser port.** The server form's daemon can also serve the browser at a loopback TCP port of its own, beside the
socket, so that a browser on the server, `tailscale serve` or a plain SSH forward of a port reaches it with no socket
to bridge. It
is **off until turned on**: until then the daemon serves the browser on its socket alone, as before. `octoboardd
browser on [--port <port>]` opens the specified port or reuses the saved port, initially **3369**. The selected port
survives restarts and turning browser access off and on again.
`octoboardd browser off` closes it and every connection made through it; `octoboardd browser status` says where it
stands (see "Browser access" in `docs/product/daemon-command-line.md`). The setting is the daemon's, not an option of
`start` or of the unit, so a service needs no change, and it is kept across a daemon's restart: a daemon restarted by a
planned restart, a failure or a service manager opens the port again as it was left. The port is bound on `127.0.0.1`
alone and serves the UI and accepts the owner key the way the socket does, so the same address opens it; while it is
open, `octoboardd address` prints the address at that port and the SSH forward of the port
(`ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:<port>:127.0.0.1:<port> <user>@<server>`) in place of the socket's,
and the daemon's owner record names the port. The daemon's own port and the browser port may never be the same: a
browser port that equals the daemon's own is refused, naming both.

**What it costs on a shared server.** The socket is closed to every other user of the server; a TCP port on loopback is
not. Any other user of the server can take the browser port whenever the daemon is not holding it (it stopped, or is
restarting), and a browser that reconnects through the owner's forward then hands them the owner key, which opens
everything the owner can do. That is why the port is off until the owner turns it on, and `browser on` says so each time.
Turn it on on a server only one person uses, or accept the cost knowingly; on a shared server keep to the socket. Anything
that runs commands as the owner, an agent included, can run `octoboardd browser on`; the owner key stays a thing a
browser cannot use to turn it on or move it (a request from a connection the owner key opened is refused), and an agent
running as the owner can read the owner key with `octoboardd address` anyway. Turning it off closes the port and cuts off
the connections made through it, and leaves the socket serving, so an address forwarded from the socket keeps opening
the daemon.

**Why the daemon's own port moved.** The daemon's own TCP port serves only local programs (the command line, the agents'
helpers, the MCP bridge), which find it in the daemon's records, so it no longer needs to be a fixed port: without
`--port` it is one the system assigns, and 3369 is left to the browser port (see "Choosing the port" below).

## Choosing the port

`octoboardd --port <port>` runs the daemon in the foreground listening on `127.0.0.1:<port>`, the same port on every
start given that option, which is the port the daemon's own records name, the one the command line, the agents' helpers
and the MCP bridge use. The port is a number from 1 to 65535; anything else, 0 included, is a usage error. Without the
option the daemon listens on a port the operating system assigns, as in the desktop form, whose application never gives
one, and so does `octoboardd start` without `--port`; the startup line and the port file name the port (see "Starting
up" in `docs/product/application-lifecycle.md`), and `octoboardd status` prints it. Nothing a user opens depends on it:
the address and SSH forward printed by `octoboardd address` depend on which browser endpoint is available. A planned
restart by a daemon
that starts its successor itself keeps the daemon's port, handing its listener to the next daemon; a start after a stop
or a failure, and the successor a service manager starts after a planned restart, may take another unless `--port`
fixed it; the sessions the daemon keeps running do not notice, since each reaches the daemon
through its own holder.

**The default browser port** is **3369**. When the browser port is open, `octoboardd address` uses its actual number
for the address and both ends of the SSH forward. When only the socket is available, the command suggests 3369 for the
local end even if a different browser port is saved.

**If the daemon's own port is already in use, startup fails.** The daemon exits with a non-zero status and an error
saying that port is
already in use, before it touches any session: the sessions of the previous run stay as they were stored. A daemon
already running against the same data directory is refused by the lock before the port is tried (see "Starting up"
in `docs/product/application-lifecycle.md`).

The daemon's own options, `--port`, `--parent-pid` and `--service-managed` (see
`docs/product/planned-restart-and-planned-stop.md`), are not accepted together with a mode (`start`, `stop`, `restart`,
`status`, `address`, `update` or the helper modes the daemon starts for its agents): such a command line is a usage
error.

## Running as a systemd user service

The repository carries an example systemd user unit, `apps/daemon/dist/systemd/octoboardd.service`, for running the
daemon on a Linux server from boot, and every Linux release archive carries it as `octoboardd.service`. Its binary path
(`%h/.local/bin/octoboardd`) is an example, and its comments say how to install and enable it by hand; the install
script's `--service` installs it with the path filled in, and with `--port` where one is given (see "Installing it as a
service" in `docs/product/installing-the-server-form.md`). What it sets:

- It runs the daemon **in the foreground**, on a port the system assigns unless `--port` is added, as the user who owns the unit, so that user's `~/.octoboard`,
  agent accounts and keys are the daemon's, and restarts it after a failure but not after a clean stop. It passes
  `--service-managed` and restarts the daemon after exit status 75 too, the status a planned restart then ends with, so
  that the next daemon runs in the unit (see `docs/product/planned-restart-and-planned-stop.md`), and records that
  status as a success, not as a failure of the unit; a copy that drops the restart on 75 must drop the option with it.
- **Standard output is discarded**, so the startup line, which carries the key, never reaches the journal, where
  whoever may read the journal could read it. The error output, which carries the log and never the key, goes to the
  journal, as plain text: the daemon colours its error output only when it is a terminal.
- **Stopping the unit** (`systemctl --user stop`, or `restart`, which stops it first) sends `SIGTERM` to the daemon
  alone, so that it makes an ordinary stop — every session's process ended and the session left *interrupted*, every
  shell terminal ended (see "The daemon on its own" above) — and allows **90 seconds** for it; systemd then kills
  whatever is still in the daemon's unit, which holds the holders and what they run only where they could not be started
  as units of their own (see the next bullets). The kept background processes and the processes left behind in a project
  (see `docs/product/background-processes.md`) are in the cgroup of the holder unit that ran their launch, not in the
  daemon's unit, and outlive both the holder's exit and the daemon's stop, as they do with a daemon started by hand; the
  next daemon takes them in as usual. Only those of a holder that runs in the daemon's unit are killed with it.
  `octoboardd stop` and `octoboardd status` work on a daemon the unit runs as on any other, and the unit does not start
  a daemon stopped that way again; a `stop` that meets a planned restart follows the next daemon the unit starts (see
  `octoboardd stop` in "Running in the background from the command line" in `docs/product/daemon-command-line.md`).
- **The process holders run as systemd user units of their own**, outside the daemon's unit, on systemd **236** or
  later, as the holders of any daemon a systemd user manager runs as a service do: the unit's `--service-managed`,
  together with the daemon's cgroup being that of a user service of its user's manager, on cgroup v2, cgroup v1 or the
  hybrid layout, is what makes the daemon start them that way (see "How a holder is detached" in
  `docs/product/process-holders.md`). Nothing that ends the daemon's unit ends them, so the sessions survive what leaves
  the programs running elsewhere: a planned restart, after which the unit starts the next daemon and it takes over the
  sessions and shell terminals in compatible holders with their screens, and a daemon that crashes or is killed
  outright, which
  the unit restarts and whose successor takes them over with their screens rebuilt (see "What a daemon start takes
  over" in `docs/product/process-holders.md`). An ordinary stop still ends every session, as above.
- **At a host shutdown**, or when the user's systemd manager stops, the daemon's unit is stopped before the holders'
  units, so the daemon makes its ordinary stop while the programs still run: every session is left *interrupted* with
  its preview frozen, every shell terminal ends, and the holders, left with nothing to run, exit. The stop of the
  user's manager then ends whatever is left, kept processes included.
- **Where a holder cannot be started as a unit of its own** — on a systemd older than 236, where `systemd-run` fails for
  it, or for every holder where a copy of the unit runs as a system service rather than a user one, which the daemon
  warns of in the journal as it starts (see "How a holder is detached" in `docs/product/process-holders.md`) — it runs
  in the daemon's unit and ends with it, with the programs it keeps: a daemon that crashes or is killed outright then
  takes those sessions' processes with it. A planned restart would too, since systemd ends whatever is in the unit when
  the daemon exits, before it starts the next daemon, so while such a holder runs a session or shell terminal the daemon
  refuses a planned restart, with the reason `holders_in_service` (see
  `docs/product/planned-restart-and-planned-stop.md`); restarting the unit with `systemctl` still restarts it, and ends
  those sessions. The refusal is decided together with admitting new programs there: once a restart is accepted, a new
  session or terminal that would run inside the service is refused until the restart completes.
- **`Delegate=yes`** gives the daemon a cgroup subtree it may write. Each agent launch is held in a group of its own
  below the cgroup of the holder that runs it (see "Which processes belong to a launch" in
  `docs/product/background-processes.md`), which for a holder unit is that unit's own cgroup; the daemon's subtree
  serves the holders that run in the daemon's unit.
- A user unit runs only while its user is logged in unless **lingering** is enabled for that user
  (`loginctl enable-linger <user>`); without it the daemon stops at logout and does not start at boot.

**The owner gets the address of a daemon the unit runs from `octoboardd address`**, run on the server as the unit's
user (see "Running in the background from the command line" in `docs/product/daemon-command-line.md`): the startup line,
which carries the launch key, is discarded. The address carries the owner key, which the next daemon the unit starts —
after a planned restart or a failure — accepts as well, so the same address keeps opening the daemon; the new launch key
that next daemon makes is recorded in turn for the commands (see "The UI the daemon serves" above).
