# octoboardd protocol

The only interface between a client and the daemon — the desktop application today, and in the server form the owner's
browser or application on another machine, through SSH (see "Two deployment forms" in `docs/architecture.md`). There is
no Tauri IPC channel and no shared state between them (see "Why the daemon is split out" there), so everything the UI
can do is in here.

The daemon binds to `127.0.0.1` on the port it is started with (`--port <port>`, 1–65535), else on an ephemeral port the
operating system assigns, which is what the application uses, and generates a key for this launch (see "Who may
connect"; a daemon that serves the browser also accepts an owner key that persists, on its way in for the browser
alone). It prints `octoboardd listening on 127.0.0.1:<port> with key <key>` on stdout as its first line, the key being
64 lower-case hex characters, and writes the port alone to `octoboardd.port` in its data directory
(`~/.octoboard/octoboardd.port`; a failed write is only logged); the key is not in that file. It lives in the daemon's
memory, in the owner-only key record `~/.octoboard/daemon.key`, and in the files of the sessions the daemon starts (see
"Who may connect"). The application reads the stdout line.

## Who may connect

The daemon trusts local processes of its own user and does not trust web pages, which can reach a loopback port and, on
a WebSocket handshake, are not subject to CORS. Every request on every route, the 404 fallback included, is checked
before any handler or WebSocket upgrade runs, against two rules that both have to hold — except that a read of a file
of the embedded browser UI needs only the first (see "The embedded browser UI" below). A request that fails the first
gets `403`; one that fails the second gets `401` with a short body.

**The `Host` and `Origin` rules** keep a page on another site, and DNS rebinding, out:

- **`Host`** must be a loopback name: `localhost`, `127.0.0.1` or `[::1]`, with any port, compared case-insensitively
  and exactly (`127.1` and the like are refused). A missing, repeated or malformed `Host` is refused. This is what stops
  DNS rebinding.
- **No `Origin` header** is allowed. Non-browser clients send none: scripts, the hook callback (`octoboardd hook`, or
  Claude Code's own HTTP hook), the MCP child process (`octoboardd mcp`), native applications.
- **An `Origin` header** (a browser always sends one on a WebSocket handshake and on a cross-origin `POST`) is allowed
  only from:
  - the packaged application's webview: `tauri://localhost`, or `http://tauri.localhost` / `https://tauri.localhost`;
  - an `http` or `https` page on a loopback host, any port — the dev servers;
  - the same origin as the `Host`.

  Anything else, including `null` and a malformed value, is refused.

**The key** keeps out what those rules let through: any page served from `localhost` (an untrusted dev server, say) and
every Tauri application, which all share `tauri://localhost`. Each launch of the daemon makes a new one from the
operating system's random source (the launch key), and every request, on every route, has to carry it as the `key` query
parameter (`?key=<key>`, the first `key` parameter counting) with exactly the value the daemon made, or, on the
browser's way in alone, the owner key below; each is compared in constant time, and a missing, wrong or empty one is
refused. On the TCP port the launch key is the only key: the owner key is refused there as any wrong key, and where the
daemon serves the browser on its socket the `401` body says so (`REFUSED_AT_PORT` in `apps/daemon/src/server/access.rs`:
a browser reaches this daemon through its own socket, not this port, and `octoboardd address` on the server prints the
SSH forward to use; for the desktop application's daemon on Windows and macOS, its browser port, which Allow browser access opens); otherwise the body is
`missing or wrong key`. The `Host` and `Origin` rules are applied first, so a request that fails them is told `403`
whatever it carries as a key.

**The owner key** is a second key, accepted in addition to the launch key on the browser's way in and nowhere else: the
browser socket (see "The browser socket" below), and, in the desktop application's daemon, the browser port on Windows
and macOS and on Windows the owner named pipe (see "Remote access"), each while its own setting is on. It is for the owner's browser, so that an address bookmarked in it keeps
working across launches. A daemon that serves the browser keeps it in the owner-only file `~/.octoboard/owner.key`, one
line of 64 lower-case hex characters, written as `daemon.key` is. The file is trusted only if it is a regular file (not
followed through a symbolic link) owned by the daemon's user with no permission bit set for group or others; any other
file at that path is replaced. At start such a daemon reads the file, and makes and writes a new key when it is missing,
is not trusted or does not hold one; a daemon that cannot read the file (which it then leaves as it is) or cannot write
it logs a warning, opens no way in and serves no browser, holding no owner key. The key then persists, across launches,
planned restarts and a service manager's restarts, until it is rotated (`POST /owner-key/rotate` below, or
`octoboardd address --rotate`). The daemons that serve the browser are the server form's, always, and the one the
desktop application starts (with `--parent-pid`) while Allow remote access or Allow browser access is on (see "Remote
access"): turning the first of them on makes it read or create the file and hold the key, and turning the last one off
makes it refuse the key and close every connection the key opened. A daemon that serves no browser never reads, creates or
accepts it: the desktop application's while both settings are off, one whose build carries no UI, one on a host with no way in for the
browser, and one that could not open it. It is the browser's key only: it is never written to `daemon.key`, a helper's
key file or a holder's record, never put in any argument, environment, log or the startup line, and the launch key
keeps every other use it has. A daemon that holds it says so in its owner record `daemon.owner` by a token,
`owner-key`, after the port and the tokens that say whether it follows an application (`application` or `alone`) and
whether a service manager starts its successor (`service` or `no-service`), and before the tokens naming its systemd
unit and the daemon it took over from (see `docs/product/files-octoboard-owns.md`); it says that the owner key is taken
at its owner endpoint, the socket or on Windows the owner pipe (the server form's always, the desktop application's while
Allow remote access is on). On Windows and macOS the desktop application's daemon while Allow browser access is on, and
on every host the server form's once `octoboardd browser on` opened one, adds `browser-port=<port>`, the loopback port
its browser way in listens on (while that port is open), whether or not `owner-key` is there. Both are read wherever they
stand after the port, so a record with neither is of a daemon that takes the owner key nowhere; the record is written
again as a setting or the port changes. An earlier build reads
only the third token of the record and takes a word it does not know there as none, and a build that reads the service
token anywhere after the port ignores tokens it does not know, so the tokens change nothing either reads.

`octoboardd address` prints the browser address, `http://127.0.0.1:<port>/?key=<key>`, with the owner key where the
daemon's record carries the `owner-key` token and `owner.key` holds a key it trusts, and with the launch key
otherwise: for a daemon that is an earlier build, and for one that serves the browser but whose file is missing,
untrusted, unreadable or holds no key, where it says on stderr that the address lasts only until the daemon restarts and
that `--rotate` makes a lasting one. The `<port>` is the fixed port a browser's machine forwards to, since the daemon's
own port is one the system assigns at each start on both forms: the browser port the daemon's record names where it
serves one, else the default browser port, the same at every start (the daemon's own port for one that takes no owner key).
For the desktop application's daemon while neither remote access nor browser access is on there is no address:
`address` says so on stderr, with exit status 1 and nothing on stdout; so it does on Windows while only remote access is
on, as the owner pipe is no browser's way in. On stderr it also says how the address is opened. For a daemon that serves the
browser it prints the forward of the way in: where the browser port is not open (Linux, and macOS with browser access off),
`ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:<port>:<socket> <user>@<server>`, `<socket>` being the socket's real
path; where the browser port is open (Windows, macOS, and the server form where it is on), the forward of the browser port,
`ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:<port>:127.0.0.1:<port> <user>@<server>`. Before that it asks the
daemon at that way in whether it accepts the key in the address, and warns when the daemon refuses it or nothing
answers. For a daemon that serves no browser, on a host with Unix sockets, it says instead that the daemon serves no
browser and that the address is for programs that take its launch key. Neither changes the status.
`octoboardd address --rotate` replaces the owner key first and prints the address with the new one. For a daemon whose
record carries the token it asks through `POST /owner-key/rotate` with the launch key from `daemon.key`, and reads the
new key from `owner.key`; a refusal or failure is said on stderr, with exit 1 and nothing on stdout. For a daemon
whose record lacks the token it replaces the file directly, for the next daemon that serves the browser, prints the
address with the launch key and exits 0, with a note on stderr; for the desktop application's daemon while neither
setting is on it replaces the file the same way, for when one is turned on, and exits 0 with the note and nothing on
stdout. With no daemon running it replaces the file when the data directory exists, creating nothing
otherwise, and exits 3 as `address` does; a daemon found running once the file is replaced is rotated through as above.

**The browser socket.** A daemon that serves the browser — the server form's, or the desktop application's while Allow
remote access is on, built with the UI embedded, on a host with Unix sockets, and able to open the socket and hold the owner
key — listens on a second listener, the
Unix socket `~/.octoboard/browser.sock` (mode 0600), beside the TCP port. It serves the same routes under the same
guard, plus the embedded UI below, and with the browser port of the desktop application's daemon on Windows and macOS
and its owner pipe on Windows (see "Remote access") is the only place that accepts the owner key. It is opened only if the data
directory is owned by the daemon's user with no permission for group or others (`mode & 077 == 0`) and no directory
above it lets another user rename it; the data directory is created with mode 0700, and an existing one the user owns
is tightened to 0700 at start. A socket file a daemon that is gone left at the path is replaced under the instance
lock; the daemon never removes it at exit. Where it cannot be opened the daemon logs why and serves no browser.

**The embedded browser UI.** A build of the daemon that embeds the UI carries the UI's build inside its binary and
serves it on the browser's way in, same-origin with the routes of this document: the server form's browser socket, and
the way in of the desktop application's daemon while remote access or browser access is on (see "Remote access"). The TCP port serves no
UI on a host with Unix sockets, nor in a daemon that follows the desktop application, on any system; a server-form
daemon on a host without them (Windows) has no browser socket and serves the UI on its TCP port instead. Its files are
the published application's and hold nothing secret, and the requests a page makes for its scripts, stylesheets and
fonts carry no key, so a read of one of them is let through without the key, still subject to the `Host` and `Origin`
rules (`403`):

- `GET /` (or `HEAD /`) gives the page itself, `index.html`; `GET` or `HEAD` of any other path gives the file of the
  build at exactly that path. No other path is answered with the page.
- Every other request — every route of this document, any path that names no file of the build, any other method on
  a file's path — needs the key: `401` without it, and with it `404` for a path no route or file answers.
  Where the daemon serves no UI (on a TCP port that serves none, or in a build that carries none), `/` is such a path.
- A file is answered with its content type and `X-Content-Type-Options: nosniff`. The files under `assets/`, which the
  bundler names after a hash of their contents, are sent as cacheable for a year and immutable; every other file,
  the page included, as `no-cache`, so a browser checks it again on every load. The page, `index.html`, is sent
  `Cache-Control: no-store` instead, so that it is not kept on disk under an address that carries the key. Every file
  is also sent `Referrer-Policy: no-referrer` and `Content-Security-Policy: frame-ancestors 'none'`.

The page loaded from `http://127.0.0.1:<port>/?key=<key>` (the address `octoboardd address` prints, below) finds the
daemon at its own origin and takes the key from its own address, adding it to every WebSocket it opens.

The launch key is handed on only to the daemon's own user and to what the daemon, or the application that started it,
starts:

- The daemon records it, after its process identity, in `~/.octoboard/daemon.key`, created owner-only, and removes it
  at stop. `octoboardd address`, run as the daemon's user, prints it in the browser address
  `http://127.0.0.1:<port>/?key=<key>`, accepting it only when its identity is the running daemon's, so the owner of a
  daemon run in the background, or as a service whose standard output is discarded, gets the key there (where the
  daemon holds an owner key, `address` prints that one instead; see "The owner key" above), with the forward
  of the way in it is opened through on standard error.

- The daemon prints it on its startup line (above). The desktop application reads it there and puts it in the window's
  URL beside the port (`?port=<port>&key=<key>`), from which the UI adds it to the URL of every WebSocket it opens
  (`/ws/control`, `/ws/term/:session`); when the application restarts a daemon that died, it rebuilds the window's query
  with the new daemon's port and key. A page the daemon is not started by, such as the UI under a dev server, is given
  the key by hand: it is read from the startup line and passed as `?key=` or `VITE_DAEMON_KEY`
  (`packages/ui/README.md`).
- Every helper the daemon starts for an agent is given it beside the port, never as an argument. Each launch writes the
  key its helpers carry (the key its process holder issued for it, or the daemon's own) to the session's
  `~/.octoboard/run/<session>/key`, created owner-only. The `hook`, `status-line`, `mcp` and `channel` modes of `octoboardd` take a
  required `--key-file <path>` naming that file beside `--port`, and send the key as `?key=` on the route they call. The
  `git-ref` and `gate-hook` modes take no key argument: they read the key from the file named by
  `OCTOBOARD_DAEMON_CREDENTIAL_PATH`, the same file, set beside `OCTOBOARD_DAEMON_PORT` in a project session's
  environment and inherited by the git hook dispatchers; the key itself is never in the environment. Where that launch
  route is gone (see `POST /git-ref/:session`), those two modes alone go to the daemon through its owner record and key
  record (above), as `address` does. Claude Code's own HTTP hook posts to
  `http://127.0.0.1:<port>/hook/<session>/<launch>?key=<key>`, written in the owner-only settings file Claude Code is given.

The key targets web pages, not local processes, in keeping with the trust model above: a process of the same user could
already drive the daemon directly. It is kept from the machine's other users, who reach the same loopback. No key the
daemon or a holder accepts is in any process's arguments, which every user can list: the daemon's own arguments and
environment do not hold it, the agent CLIs' command lines (Claude Code's `--settings` and `--mcp-config`, Codex's `-c`
options, Grok Build's) and the helpers' name only the key file, and the MCP helper's `--token`, which is on its command
line, is of no use without the key. A process's environment is readable by its own user alone on Linux, macOS and
Windows, and only a project session's agent has the key there. The files that hold it are created owner-only, from their
first byte: the key file (mode 0600), Claude Code's `claude-settings.json` (mode 0600, the settings JSON its
`--settings` names, with the HTTP hook's address) and the key record `daemon.key` (above, mode 0600). The hook script
(mode 0700) and Grok Build's `grok-home/config.toml` (mode 0600, a copy of the user's configuration with the MCP server
appended) name the key file only. The session's files are in its scratch directory, `~/.octoboard/run/<session>/`, which
is created with the daemon's default permissions (0775 under a umask of 0002), so it is the files' own modes, and the
data directory above it (mode 0700 on Linux and macOS), that keep them private, and they are removed with that directory when the agent exits. On Windows the hook script is `hook.cmd`,
and a file has no mode: what keeps these private is the access control list of the data directory, made the user's own
at start, which every file below it inherits. A session taken over from an earlier build keeps its key on its helpers'
command lines until it ends. A new client therefore sends the key, and either sends no `Origin` or is served from one of
the origins above. A client reaching the daemon under any other host name is refused until the rule is widened
(`host_allowed` in `apps/daemon/src/request_guard.rs`).

Every request's body is read before any answer goes out, a refusal (`403`, `401`), a `404` and a `405` included, so a
client may write a request's head and its body separately and still read the answer instead of a connection reset. This
holds for the daemon's listeners and a process holder's helper routes alike. The Host, Origin and key checks come first
(on a holder, also that the key is the launch key of the session the path names or, on `/mcp/:token`, of a launch not
bound to another token): a refused request has its body read and thrown away, never held, and an admitted one is held
whole before its route runs. A body is read up to 2 MiB, the most any route takes: one whose `Content-Length` is over
that, or a chunked one that passes it, is answered `413` after the checks, without the rest being read, and a client
that sends more anyway may find its connection reset in place of the answer. A body whose framing is malformed is
answered `400`.

## What every client implements

The conventions a client has to follow whatever it does, each in a few lines; the details stay in the sections linked.
Each request's, event's and record's fields, with their types and meaning, are in the schema in `contracts/protocol/`
(see "Versions and compatibility").

### Framing and the envelope

Every WebSocket message is a text frame holding one JSON object. A request is its own fields plus an optional `id`
string in one flat object, so no request field is named `id`; the reply to it carries the same `id` (see
"`GET /ws/control` — management and status").

### Replies and broadcasts

A request with an `id` is answered on the asking socket with `ack`, `error` or a typed reply carrying that `id`; a
request's own `error` is never broadcast. A connection opens with `hello`, then `snapshot`, followed by the prompts and
session requests still waiting, and is sent a fresh `snapshot` (and those again) whenever it fell too far behind the
broadcasts: these go to that connection alone, and a client replaces its state with each `snapshot` it is sent. Every
other event without an `id` is a broadcast and goes to every connected client, whoever caused it, except the three
conversation events (`session_conversation_changed`, `session_conversation_replaced` and `session_conversation_ended`),
which go only to the connections that follow the session (see "Following a session's conversation").

### Absent, null and given

- An update field is tri-state: a key left out leaves the value alone, `null` clears it, a value sets it. In the
  generated TypeScript such a field reads `?: T | null`, and in the schema it is left out of `required` and allows
  `null`. A client generator for another language has to tell a missing key from `null` (Swift's `Codable`, for one,
  does not by default).
- In a create, an absent field takes the default. An absent boolean is false, unless the field's own row says it
  defaults to true (`detect_default_agent`, `include_paths`, `apply_consoles`, `apply_clone_dir`, `enabled`).
- Instants are milliseconds since the epoch.

### Naming

Requests, replies, events and MCP tools follow the rules in "Names": the verbs, the fields a request acts on, and one
name per operation across the control socket and the MCP tools.

### Path encoding

A path, an entry name or a branch name that comes from the file system or Git travels in one canonical form, with
`%XX` for each byte that is not part of valid UTF-8; a client decodes it for display and sends back the form it was
given. Which fields are wire paths is said where they are defined (see "Wire paths").

### Browse requests

The requests that read a project's files share one lane per connection: the `slot` field, whether a person asked for
the reply (`asked_by_person`), budgets on how much is
pending and how much one reply carries, the rule for telling a stale reply from a current one, and `part_bytes`, which
asks for a reply in parts no frame of which outlasts a slow link's write limit (see "Browsing a project").

### Heartbeat

A client answers the daemon's WebSocket pings, which browsers and WebSocket libraries do on their own, and may send
`ping` to hear from the daemon regularly; the daemon drops a connection that falls silent, and a client that pings can
do the same (see "The heartbeat").

### The key

Every request on every route carries the daemon's key as `?key=`, the WebSocket upgrade included; only a read of a
file of the embedded browser UI needs none (see "Who may connect").

### Versions and compatibility

The first frame on every control connection is `hello`, `{"type": "hello", "generation": 6, "daemon_version":
"0.1.0"}`: the protocol generation the daemon speaks and its release version. Its shape is frozen across generations, so
a client of any generation can read it: fields may be added to it, never removed or given another meaning. The
terminal socket has no hello; the control socket's speaks for the daemon.

Within one generation the protocol only grows, and each side tolerates what it does not know:

- **Daemon to client.** A client ignores an event `type` it does not know, ignores a field it does not know, and takes
  an enum value it does not know as that enum's stated fallback; where this document states none, the record carrying
  it is still shown and the client does not act on the unknown value (as for an unknown `code`, whose `message` is
  shown). Output enums may therefore gain values within a generation: a new agent, status or reason is not a break.
  A provider id is such a value: a provider the client has no presentation of its own for is shown by the label the
  `snapshot`'s `providers` serves.
- **Client to daemon.** The daemon ignores a request field it does not know (requests are never read with
  `deny_unknown_fields`), answers a `type` it does not know, or an enum value or shape it cannot read, with `error`
  `unreadable_request`, and never adds a required input within a generation.
- **A break of a released generation raises the generation**: a removed or renamed request, event, field or value; a
  changed type; a newly required input; a changed meaning. Everything else is additive and keeps the number. A value
  of an output enum that only the daemon sends may be dropped within a generation when every released client of that
  generation reads an unknown value by a stated fallback and already handles what replaces it (the MCP inventory's
  `unsupported_agent`, replaced by the `provider_unsupported` refusal).
- **Only between released versions.** In principle, version changes and migration code are written only between
  released versions: the generation is raised only for a break against a released generation, so that a client of the
  released one stops at the `hello`. A break to anything no release has carried yet is made in place, within the
  generation it already has. The same holds for the configuration document's `version` (see "Version" under the
  configuration export) and the database's schema version (`SCHEMA_VERSION` in `apps/daemon/src/store/schema.rs`).
- **On mismatch** the client does not proceed on a guess: a client whose generation differs from the hello's
  `generation` closes the socket, does not reconnect, and tells the user both versions. A `snapshot` arriving with no
  hello before it comes from a daemon older than the hello and is treated as a mismatch.

The generation is `GENERATION` in `apps/daemon/src/protocol/version.rs`. A daemon test, the compatibility guard, holds
the current schema to the last release's: against the snapshot in `contracts/protocol/released/` (a `release.json`
naming the release and its generation, and that release's schema files once it carried them) a change may only add,
until `GENERATION` is raised. Inputs may only accept more and outputs only give more; the guard does not compare output
enum values, which may grow within a generation. `release:version` refreshes the snapshot in its version commit. Two
descriptions are rendered from the wire types and committed, each by a daemon test that fails when the committed files
are out of date and, run with `OCTOBOARD_WRITE_BINDINGS=1`, rewrites them instead:

- **The JSON Schema** (draft 2020-12) in `contracts/protocol/`, the language-neutral description a client in another
  language is generated from: `OCTOBOARD_WRITE_BINDINGS=1 pnpm test:rust -p octoboardd protocol::schema`. Each file is
  one channel and direction (`control-input`, `control-output`, `terminal-input`, `terminal-output`) and is the schema
  of one text frame on it, with every named type a `$defs` entry and each field's meaning in its `description`; its
  `x-octoboard-protocol` states the generation, the channel and the direction. A request is described as the daemon
  reads it and an event as the daemon writes it, so a type both sides send can differ between the files. A property
  that may be left out allows `null` only where the protocol lets a client send one, whether as a value of its own,
  as in a tri-state update field, or as the same as leaving the key out, or where the daemon writes one; a code is a
  plain string. A property is often a `$ref` with sibling keywords (a description, a narrowing `enum`), which apply
  together with the reference, as from draft 2019-09 on. This document keeps the rules that hold across requests and
  events and the behaviour behind them; the schema has each field's type, and a daemon test holds the schema and the
  TypeScript bindings below to the same optional and nullable fields.
- **The TypeScript bindings**, `packages/ui/src/protocol.generated.ts`:
  `OCTOBOARD_WRITE_BINDINGS=1 pnpm test:rust -p octoboardd bindings`, which also writes the generation as
  `PROTOCOL_GENERATION`, so a client built from them cannot drift from the daemon's number. Every string enum is
  declared closed, the values a client knows and sends; every position in a type the daemon sends (reachable from
  `Event` and `TermEvent`) names it `Received<Enum>`, declared once as `Enum | (string & {})`, and a field narrowed to a
  union of string literals is opened the same way, so a `switch` that must cover every value, or a lookup by a received
  value in a `Record<Enum, …>`, fails to type-check until it handles a value a newer daemon of the same generation adds;
  a plain comparison is not checked. A record a request and an event both carry is opened on both sides, so its request
  field accepts any string in TypeScript; the daemon answers an unknown value with `unreadable_request`. A tagged
  union's discriminant is a single literal and stays closed: a client handles an unknown variant by hand.

### The MCP contract

The MCP route's server key, tool naming and call shape are frozen as well (see "The MCP server as a contract").

## `GET /ws/control` — management and status

Text frames, JSON, one object per frame. The daemon's first frame on a connection is `hello`, its second `snapshot`.
Every client request may carry an `"id"` string; the daemon answers that request on the asking socket with `ack` or
`error` carrying the same `id`. State changes are broadcast to every connected client regardless of who caused them.

The request id and the request's own fields share one flat object, so **no request field is named `id`**: what a
request acts on is named for its kind — `console`, `project`, `session` (and `console_id` / `project_id` where a record
is being placed under another). A field named `id` would collide with the envelope's and leave the daemon acting on
the request id as if it were a record id.

### The heartbeat

A control connection can die with no close on either side, so each side watches the other for silence:

- **The daemon** sends a WebSocket ping every 15 seconds, ahead of anything else waiting to be written, and drops a
  connection that has sent it no frame at all for 45 seconds, releasing what it held: its place among the broadcasts'
  listeners, its browse lane and its queues. Any frame counts, the pong answering a ping included, so a client that
  answers pings needs nothing else to stay connected (a WebSocket library answers only while it is being read).
- **The client** may send `ping`, answered with `ack` and changing nothing, so that it hears from the daemon within its
  own timeout even when nothing else happens; when that passes in silence it takes the connection as lost without
  waiting for a close event, which a dead connection may never deliver, and reconnects to a fresh `snapshot`. A
  daemon that predates `ping` answers it with an `unreadable_request` `error` carrying no `id`, which is a frame all
  the same, but reads to a client as a broadcast error.

The terminal socket has no heartbeat of its own.

### Client to daemon

| `type` | Fields | Meaning |
|---|---|---|
| `create_console` | `name`, `default_agent`, `project_session_agent?`, `accounts?`, `launch?`, `project_session_launch?`, `icon?`, `console_session_prompt?` | The daemon creates the console's working directory under `~/.octoboard/consoles/<id>/`. `icon` is validated first, as in the "Records" notes below: a failure is answered with `icon_not_an_image` or `icon_too_large`, and a blank value means unset. `console_session_prompt` is the user's own text added at the end of the console session's instruction file (see `docs/product/launching-agents.md`, "The console session's instruction file"): it is trimmed, and absent or blank means none. `accounts` is an object keyed by agent (a provider id, today `claude`, `codex`, `grok`) naming the account this console should reference for that agent, by id; an agent left out, or `null`, means the agent's default account. An id that names no account, or an account of another agent, is answered with `unknown_account`, and nothing is created. Console sessions inherit the console's `default_agent` unless an explicit agent is chosen when opening one. `project_session_agent` is the agent a project session falls back to when its project has no default agent; absent or `null` follows `default_agent`. `launch` is an object keyed by agent whose values are `{model?, effort?, compatibility?}`, the model, reasoning effort and compatibility switches a console session is launched with, one set per agent in that agent's own spelling; they are trimmed, and an agent or a field left out, or blank, means the agent's own default (a switch left out follows the agent's value in `Settings.provider_settings`, a held `compatibility` entry being `true` or `false`; an unknown switch is refused as `unreadable_request`). `name` is trimmed and cannot be blank (`field_required`), and a model or effort is checked as in `update_project` (`invalid_launch_setting`); nothing is created when any is refused. `project_session_launch` has the same shape as `launch` and holds the model and effort a project session falls back to when its project sets none, trimmed, absent or blank meaning the agent's own default; they are checked like the console session ones. |
| `update_console` | `console`, `name?`, `default_agent?`, `project_session_agent?`, `accounts?`, `launch?`, `project_session_launch?`, `icon?`, `console_session_prompt?`, `base_versions?` | `project_session_agent`: absent leaves it alone; an explicit `null` clears it, so project sessions follow `default_agent` again; an agent replaces it. `accounts` is an object keyed by agent, and for each agent independently: a key left out leaves the console's reference alone; an explicit `null` clears it, back to the agent's default account; an id is validated as in `create_console` and replaces the reference. A reference left alone is not checked again. `icon` follows the same absent / `null` / blank rule, clearing back to the default glyph. `console_session_prompt` follows the same absent / `null` / blank rule, clearing back to none; the console's instruction file is rewritten at once. A console session begun afterwards reads it on every agent; a resumed Claude Code or Codex session reads it too, while a Grok session never does within its life (`docs/agent-cli-reference.md`, "Injecting Octoboard into each agent"). Only sessions opened afterwards take a changed reference (see `Session.account_id`). In `launch`, `{model?, effort?, compatibility?}` for each agent left out leaves that agent alone, and within one a field left out is left alone, an explicit `null` or a blank string clearing it back to the agent's own default (in `compatibility`, a switch left out is left alone, `null` goes back to following the agent's value, a boolean holds the console's own); a console session that is opened or resumed afterwards inherits the console's current values unless it has its own override, and one already running keeps what it started with. Project sessions never read them (they read `project_session_launch`). Existing sessions keep their recorded agent. A model or effort that is being set, and is not blank, must be one the agent offers under the account its sessions would run with, by the list `list_agent_models` answers with, or the request is refused with `invalid_launch_setting`; a value left as it is is not checked again, and an agent whose list could not be read (`unavailable`, or no model in it) takes any value. `name` is trimmed and cannot be blank (`field_required`). `project_session_launch` follows the same rule and the same check, and is read at every launch by the project sessions whose project and override leave the value unset. `base_versions` (an object of path to version, each the version of a field this request changes that the client read) checks the write: see "Checked writes". |
| `delete_console` | `console` | Takes its projects and all their session records with it, and stops each project's processes (see "Process trees"). Refused while any of them is still running |
| `add_project` | `console_id`, `source` (`local`\|`parent`\|`git`), `path?`, `remote_url?`, `name?`, `default_agent?`, `accounts?`, `launch?`, `detect_default_agent?`, `tags?`, `description?`, `git_workflow?` | `local` associates one directory, creating missing parent directories and initializing a new empty git repository at the missing project directory on submission; existing directories are associated as they are; `parent` associates every git repository directly beneath `path`; `git` clones `remote_url`, any git remote, into `path` (used as the parent directory) and associates the clone; a `local` directory that does not exist yet and a `git` source need the user's `git`, and one that cannot be found is `binary_not_found` (see "Git environment"), nothing being created or cloned; every added project records its repository's remote URL (`remote_url`, see the "Records" notes below): a clone keeps the URL it was given, and a `local` or `parent` project takes the one read from its directory, or none when the directory is not a repository or has no remote, which is not an error; `path` is required for `local` and `parent` only, and a `git` request without one clones into `default_clone_dir` of the settings. A `path` must be absolute or start with `~/`, and is stored lexically normalised (`.` and `..` folded, no trailing slash); a relative one is refused, because the trusted directories compare project paths and a relative path means nothing to them. A directory the console already has a project at is not associated again, whichever way it is written: a path through a symbolic link, or in another case on a case-insensitive file system, names the same directory (compared by device and inode, the stored path staying as it was given), except while the console's existing projects cannot be looked at within the deadline, when only the normalised text is compared; a path that is the same text once normalised is the same directory even where nothing can be read at it. An absent or blank `description` means none; it is stored trimmed, and ignored for a `parent` directory that adds more than one project, as `name` is. Absent `default_agent` lets the daemon store one detected from each directory's marker files, or none (rules in `docs/product/projects.md`, "The project's default agent"); an absent `detect_default_agent` is true, and false stores none, for a client that has already shown the user the detection (`detect_directory_agent`, `probe_git_remote`) and sends what it showed. Absent `tags` means none, and each added project takes the same list, normalised as in the "Records" notes below. `accounts` is an object keyed by agent whose values are a `ProjectAccount` (see the "Records" notes below) saying which account the project's sessions of that agent should read; an agent left out, or `null`, means inheriting the console's reference for that agent, and `{"kind":"default"}` the agent's default account. An `account` kind that names no account, or an account of another agent, is answered with `unknown_account`, and nothing is cloned or stored. `launch` is an object keyed by agent whose values are `{model?, effort?, compatibility?}`, the model, reasoning effort and compatibility switches the project's sessions are launched with, one set per agent in that agent's own spelling; they are trimmed, and an agent or a field left out, or blank, means the console's project session value for that agent, else the agent's own default (a held `compatibility` entry, `true` or `false`, wins over the console's project session set and the agent's value in `Settings.provider_settings`; an unknown switch is refused as `unreadable_request`). Each added project takes the same values. A given model or effort is checked as in `update_project`, except for a project of `import_configuration`, whose document's values are stored as they are. `git_workflow` is an object of the project's own git workflow settings (`development`: `in_place`, `branch` or `worktree`; `squash_before_delivery`, `rebase_before_delivery`, `delivery`, `revert_gate`); the object, or any item in it, absent or `null` follows the application-wide value, and a `development` that is none of the three or a `delivery` that is none of `ask`, `merge` or `pull_request` is refused as a malformed request, before anything is cloned or stored. `squash_before_delivery`, `rebase_before_delivery` and `delivery` apply only while the project's resolved `development` is not `in_place`, and their values are kept while it is; `revert_gate` applies whatever `development` is. Each added project takes the same values. A blank `name` is read as absent: a single project takes its directory's name, and so does each of several found under a parent directory; an explicit `name` applies when a parent directory finds exactly one repository. An explicit name is limited to 100 Unicode scalar values, and a description to 2,000, counted after trimming; an overlong field is refused with `field_too_long` before anything is cloned or stored. Ignored text for several parent-directory projects is not checked, and directory-derived names and imported configuration values retain their full text. |
| `update_project` | `project`, `name?`, `default_agent?`, `accounts?`, `launch?`, `pinned?`, `tags?`, `description?`, `git_workflow?`, `base_versions?` | An absent `default_agent` leaves it alone; an explicit `null` clears it, so the project follows the console's project session agent again. `accounts` is an object keyed by agent, and for each agent independently: a key left out leaves the project's reference alone; an explicit `null` (or `{"kind":"inherit"}`) puts it back to inheriting the console's reference for that agent; `{"kind":"default"}` makes it the agent's default account; an `account` kind is validated as in `add_project` and replaces the reference, and a reference left alone is not checked again. In `launch`, an agent left out is left alone, and within one agent's `{model?, effort?, compatibility?}` a field left out is left alone while an explicit `null` or a blank string clears it back to the console's project session value for that agent, else the agent's own default (in `compatibility`, a switch left out is left alone, `null` goes back to following the console's project session set, a boolean holds the project's own). Only sessions opened afterwards take a changed reference (see `Session.account_id`); a session that is opened or resumed afterwards inherits the project's current model and effort unless it has its own override, and one already running keeps what it started with. An absent `pinned` leaves the pin alone. An absent `tags` leaves the tags alone; a present array, even an empty one, replaces them wholesale; an explicit `null` is the same as absent. An absent `description` leaves it alone; an explicit `null` or a blank string clears it, and any other text is stored trimmed. A model or effort that is being set, and is not blank, must be one the agent offers under the account its sessions would run with, by the list `list_agent_models` answers with, or the request is refused with `invalid_launch_setting`; a value left as it is is not checked again, and an agent whose list could not be read (`unavailable`, or no model in it) takes any value. `name` is trimmed and cannot be blank (`field_required`). A changed name is limited to 100 Unicode scalar values, and a changed description to 2,000, after trimming (`field_too_long`); no text is truncated. A legacy overlong value left alone or resubmitted unchanged is accepted, so unrelated settings remain editable. `git_workflow` is an object of the project's own git workflow choices (`development`, `squash_before_delivery`, `rebase_before_delivery`, `delivery`, `revert_gate`), and per item: absent leaves it alone, an explicit `null` goes back to following the application-wide value in `Settings.git_workflow`, and a value sets the project's own; an unknown `development` or `delivery` is refused when the request is parsed. `squash_before_delivery`, `rebase_before_delivery` and `delivery` apply only while the project's resolved `development` is not `in_place`, and their values are kept while it is; `revert_gate` applies whatever `development` is. `base_versions` (an object of path to version, each the version of a field this request changes that the client read) checks the write: see "Checked writes". |
| `delete_project` | `project`, `stop_sessions?`, `trash_directory?`, `force_remove?`, `inspection?`, `delete_memory?` | Removes the association and the project's session records, archived ones included; touches the directory only when `trash_directory` (absent means false) is true: the directory is then moved to the system Trash (recoverable, never deleted outright) after any running sessions are stopped and before the project is removed, so when the move fails the request fails with `project_directory_trash_failed` and the project is kept for a retry. A session started in the project while the directory moves is archived before the project is removed, even when `stop_sessions` is false. A directory that no longer exists is skipped and the project is removed as usual. The move uses `NSFileManager` on macOS (no Finder permission needed), so Finder's "Put Back" may be unavailable; the folder is recoverable from the Trash. Refused before anything is stopped, with the project kept, with `project_directory_protected` for the home directory, the root of a disk (`/` or a mount point), or a directory holding Octoboard's own data, and with `project_directory_shared` while another project's directory is the same as, inside, or holds this one, or another project's Git repository (a linked worktree's, say) lies inside it. Directories are told apart by device and inode, never by their paths' text, so a symbolic link, a case-only respelling, a bind mount or a macOS firmlink naming one directory makes no difference. Another project's path, the home directory's or Octoboard's data directory's, with nothing at it or that cannot be read for want of permission, is compared by its text instead, as written and, where it resolves, as resolved. Any other path that cannot be resolved — this project's own folder when it cannot be read, an I/O error, a file system that reports no inode, a look that gives no answer within a few seconds — counts as overlapping: another project's refuses with `project_directory_shared` naming that project, and the project's own, the home directory's or Octoboard's data directory's with `project_directory_trash_failed`; the root of a disk is refused with `project_directory_protected` before either. With `trash_directory` and `inspection`, the token an `inspect_project_removal` refusal carried, the request is refused with that inspection's error, even once the path that decided it resolves, so a removal confirmed after an inspection that listed nothing takes nothing along; the token is then used up. With the token a `project_removal_inspected` carried, the worktrees that inspection held back are left even once whether they are or hold another project's folder can be told, and reported as left; that token is kept until the project is removed, so a request that fails before the removal stands, and is sent again with it, holds them back too. A request without `inspection`, or with a token no longer kept (used, its project removed, pushed out by newer ones, the daemon restarted), looks for itself. Another project at something other than a directory (a file, or a link to one) is in the way only when the directory holding its path, or the directory holding what a link there resolves to, is or lies in this one; a project whose own path is a file or a link that leads nowhere is moved as itself and refused, with `project_directory_shared`, only when another project's directory holds it, another project is at that same entry or at a link to it, or another project's path could not be looked at. Refused with `project_has_running_sessions` while the project has live sessions, unless `stop_sessions` (absent means false) is true: the running ones are then ended first, exactly as `archive_session` ends one (the deepest level of binding first — the sessions bound to a project coordinator, then that project coordinator, then the independent ones — so a parent is never refused over them; a console session belongs to no project and is left running, and a project coordinator's binding to one goes with the project coordinator's record), and the project goes with them. A session being launched or resumed at that moment is not stoppable, so it refuses either way. The project's processes (the trees no session owns: kept under it, and left behind in its folder; see "Process trees") are stopped once its sessions are, before the folder moves, whether or not `trash_directory` is set. Without `trash_directory` no branch or worktree is touched. With it, what `inspect_project_removal` describes goes too, after the project is removed and once its sessions' processes have ended: the outside worktrees are moved to the Trash whatever they hold, except one that is or holds another project's folder, or of which that cannot be told (reported as left, `failed`), each looked at again just before they are moved, so one that has come to be so since the request stays too; a `locked` one only when `force_remove` (absent means none) names it as `locked` and without uncommitted changes it did not show, and unlocked once it is in the Trash where the repository outlives the folder — and where the repository outlives the folder its worktree records are pruned and the branches no worktree still has checked out are deleted: with `git branch -D` one `force_remove` names (as a `branch` entry carrying the `tip` the inspection showed) that still points at that commit, with `git branch -d` any other that is merged, while an unmerged one that has moved since, or that `force_remove` does not name, is left and reported as `unmerged`; one still checked out in a worktree that was to go and did not, other than a locked one that was kept, is reported. The request itself reads no worktree's status and makes no merge check; the removal after it checks a branch's merge only where `force_remove` does not name it at its tip. A failure there never fails the request; it is reported as `session_branches_not_removed`, or as `project_branches_not_determined` when what goes along could not be found out at all. With `delete_memory` (absent means false) the memory of the project's place is deleted with it (`memories_deleted`), refused with `memory_place_in_use` before anything changes while another project, of any console, is at the same place; without it the memory stays, for the place's next project or `list_orphaned_memories`. Every removal broadcasts `orphaned_memory_list` |
| `inspect_project_removal` | `project` | Replies with `project_removal_inspected`: in `processes`, the project's processes, which `delete_project` stops with or without `trash_directory` (`ProcessTree`s with no `session_id`, see "Process trees"; `list_processes` with the `project_id` lists the same trees, which a client can ask for when the inspection is refused); and what `delete_project` with `trash_directory` would also remove now, as `SessionBranchItem`s (see "Branches and worktrees bound to a session"). When the folder holds the repository (it is the main worktree), that is every linked worktree of the repository outside the folder, bound to a session or not (`session` null, and `branch` null for one with a detached `HEAD`), since none works once the repository is gone. When the repository outlives the folder (the folder is part of a bigger repository, or a linked worktree), it is the linked worktrees bound to the project's sessions outside the folder and the bound branches, but not a branch checked out in a worktree that stays. A worktree that is or holds another project's folder never counts, nor one that is the home directory, the root of a disk or a directory holding Octoboard's data, nor does the main worktree, and one of which that cannot be told (as in "Branches and worktrees bound to a session") is held back: listed among the items as `failed` with `cause` `project_folder_unknown`, as one that stays. The answer then carries `inspection`, a token the worktrees it held back are kept under, for the `delete_project` confirmed after it to send back, so that it leaves them even once they can be told; an answer that held none back carries none. `state` says whether a worktree has uncommitted changes, which goes either way, and whether a branch is merged; a branch the client names back in `delete_project`'s `force_remove` with the `tip` shown goes whatever its state while it still points there, and any other only if merged (see `delete_project`); a `locked` worktree, whose `uncommitted` says whether it has changes, goes only when `delete_project`'s `force_remove` names it, and a branch it has checked out only with it. Refused as `delete_project` with `trash_directory` would be (`project_directory_protected`, `project_directory_shared`, or `project_directory_trash_failed` when a path it depends on cannot be resolved), each of which a client takes as nothing to list rather than as a failure, with `binary_not_found` when the user's `git` cannot be found (see "Git environment"), and `unknown_project` for an unknown project. A refusal because a path could not be resolved (`project_directory_trash_failed`, or `project_directory_shared` naming a project whose path could not be) is kept under a token of its own, which the error carries as its `inspection` param, for the `delete_project` confirmed after it to send back (see there); any other refusal carries none. The daemon keeps the four newest tokens of either kind per project at most, drops them with the project or its console, and keeps none for an inspection that ends after its project is gone |
| `list_dir` | `path` | Answered with `dir_listing` on the asking socket |
| `detect_directory_agent` | `path` | Answered with `agent_detected`: the agent the directory at `path` is set up for (marker rules as for `add_project`), or null for none, several, or one known not to be installed. The reply also includes `directory_exists`: true for an existing directory, false for a missing one, so a client can explain that submitting will create an empty project. A missing directory answers with null without creating anything, so a client can submit it to `add_project`; its existing ancestors must be directories. A `path` that is not absolute or is not a directory is refused with `path_not_absolute` or `path_not_a_directory`, and one that cannot be looked at for another reason (a denied look, say) with `directory_unreadable`; dangling or looping symbolic links are refused rather than treated as new directories |
| `probe_git_remote` | `remote_url`, `asked_by_person?` | Answered with `agent_detected` for the remote's top-level names, or refused with `git_remote_unreachable`. Does a shallow, blobless, checkout-less `git clone` into a scratch directory and lists its top level, so it proves the remote can be read with the user's credentials. Runs in the same non-interactive environment as a clone; the fetch is bounded by a 60 second deadline and the scratch directory is removed when the probe ends. An empty repository is reachable and answers null. `asked_by_person` is set by a client when a person pressed Try again, not as the user types: a `git` the cached shell snapshot does not find is then looked for once more in a fresh one (see "Git environment") |
| `list_agent_models` | `agent`, `account?` | Answered with `agent_models`: the models `agent` currently offers, read from the catalogue of the account `account` names (an account id; absent is the default account). An `account` that does not exist or belongs to another agent is refused with `unknown_account`. Nothing else is a refusal: a missing binary, no network, a non-zero exit or output past 8 MiB, output that cannot be read or a command that runs past 15 seconds, or an account whose configuration directory does not exist are an empty list with a reason (see "Agent models" below). Never touches a session or the stored accounts |
| `locate_conversation_to_resume` | `project`, `agent_session_id` | Answered with `conversation_located`: where a conversation is held, for the new-session dialog of `project`'s Resume tab. A session that records the id comes first, whatever its agent: an archived session of `project`, another session of `project` (not archived), or a session outside `project` (another project's, or a console session, in any state). Otherwise the agents' own records are searched in the default account and every stored account of each agent that is available and added, in the directory a launch of that account would use (the default account's from the launch's shell environment, as `open_session` takes it, a fallback environment where the login shell's cannot be read); when several hold it, the one whose record was written to last wins. An `agent_session_id` that is not a UUID is refused with `resume_id_invalid`, a `project` that does not exist with `unknown_project`. Reads the disk only |
| `start_account_login` | `agent`, `account?` (an account id; absent or null is the agent's default account) | Signs the account in with its agent's own CLI, run in the background (no terminal, no window) against the account's config directory; see "Account login" below. Answered with `ack` once the CLI is running; progress and outcome follow as `account_login_updated`. Refused: `unknown_account`, `agent_not_available`, `shell_environment_timeout`, `binary_not_found`, `provider_unsupported` (`operation` `sign_in`: the agent's provider declares no `capabilities.login_flow`), `login_already_running` (this account has a login running), the code the agent's provider declares for a sign-in while another of its accounts is being signed in, for a provider whose sign-in takes one account at a time (`provider.codex.login_busy`: a Codex login runs for any account), `account_being_removed` (a `delete_account` with `trash_directory` is running for the account) |
| `sign_in_account_mcp_server` | `agent`, `account?` (an account id; absent or null is the agent's default account), `server` (the server's name as `read_account_mcp_inventory` lists it) | Signs the account in to a locally configured MCP server that uses OAuth, through the agent's own login command (for Codex, `codex mcp login`), run in the background under the account's home as the account's other CLI runs are, with the CLI opening the browser itself; offered for a server whose `oauth_sign_in` is true. Answered with `account_mcp_server_auth_ended` once the CLI has ended, which can take up to ten minutes (the run is given up on as `timed_out` then). A second request for the same server of the same account while one runs joins it and gets the same outcome. The daemon does not read the inventory again; the client does once it has the answer. Refused before anything runs: `unknown_account`, `provider_unsupported` (`operation` `mcp_sign_in`: the agent's provider has no such command), `agent_not_available`, `shell_environment_timeout`, `binary_not_found`, `account_being_removed`, `mcp_server_auth_busy` (a sign-out of the same server is running). See "Account MCP inventory" below |
| `sign_out_account_mcp_server` | `agent`, `account?`, `server` | Signs the account out of an MCP server through the agent's own command (for Codex, `codex mcp logout`); a server with no stored sign-in counts as signed out. Answered with `account_mcp_server_auth_ended` once the CLI has ended, within a minute (`timed_out` past it). It cannot be cancelled. A second request for the same server joins the first. Refused as `sign_in_account_mcp_server` is, with `mcp_server_auth_busy` while a sign-in of the same server is running |
| `cancel_account_mcp_sign_in` | `agent`, `account?`, `server` | Ends the account's running sign-in to the server and kills its CLI. Answered with `ack`; the `sign_in_account_mcp_server` request is then answered with status `cancelled`. Refused: `mcp_sign_in_not_running` (no sign-in of that server runs for the account; a sign-out does not count) |
| `cancel_account_login` | `agent`, `account?` | Ends the account's running login and kills the CLI. Answered with `ack`; `account_login_updated` with `cancelled` follows. Refused: `login_not_running`; it looks only at the logins running, so a login whose account was just deleted can still be cancelled |
| `answer_account_login_question` | `agent`, `account?`, `question` (the `id` of the question the login waits on), `answer` (`"yes"`, `"no"`, `{secret_text: string}`, or `{choice: string}`) | Brings the user's answer to the question the account's login waits on (`AccountLogin.question`); see "Account login" below. Answered with `ack`; the login goes on, and `account_login_updated` follows without the question. Refused: `login_not_running`; `login_question_not_open` when the login is not waiting on that question |
| `check_agent_clis` | `agent?` | Checks the installed CLI of the agent, or with none of every agent not known to be missing, in the background: its version, how it was installed and the latest version published for that; see "Agent CLI versions" below. Answered with `ack` at once; each agent's result follows as `agent_cli_status_updated`. An agent already being checked or updated, or checked or updated within the last 30 seconds, is left alone. Looking up the latest version is best-effort, so a failure is carried in the status, not sent as an `error` |
| `check_daemon_update` | — | Checks the release manifest of the daemon's channel for a newer daemon, in the background; see "Daemon updates" below. Answered with `daemon_update_check` once it is known whether a check started; the result follows as `daemon_update_status_updated`, which also announces that the check started. Nothing is started while a check or the download runs, within 30 seconds of the last one, or once an update is installed, and the reply then says so (`started` false). Refused with `daemon_update_unavailable` where `snapshot.daemon_update` is null |
| `update_daemon` | — | Downloads the update the last check found, checks it and replaces the daemon's own executable with it, in the background; the daemon keeps running the build it started as until `restart_daemon`. Answered with `daemon_update_started` once it has started; its progress and outcome follow as `daemon_update_status_updated`, whose `install.started_at` is the reply's `started_at`. The daemon never does this on its own. Refused: `daemon_update_unavailable`, `daemon_update_running` (a download of this daemon's, or an `octoboardd update`, runs), `daemon_update_installed` (an update has replaced the executable already and awaits the restart), `daemon_update_nothing_to_install` (the last check found none), `daemon_update_not_writable` (the user the daemon runs as may not replace its executable: nothing is downloaded), `daemon_shutting_down` |
| `restart_daemon` | — | Restarts the daemon in place, the planned restart `octoboardd restart` makes: every session keeps running, with its screen, under the daemon that starts from the file now at the daemon's launch path, on the same address and key; the connection closes and the client reconnects. Answered with `ack`. A client that restarts to run an update asks `handover_check` first, with the status's `installed.holder_floor` and `installed.version`, to tell the user which sessions the restart interrupts. Refused with `daemon_update_unavailable` where `snapshot.daemon_update` is null, with `daemon_update_running` while this daemon downloads an update (a restart would end the download), with `daemon_shutting_down` while a stop, restart or handover is under way (the stop asked for first stays the one made), with `holders_in_service` where the daemon leaves its next start to a service manager and a process holder it started runs inside its own systemd service (as for `planned_stop`), and with `agent_update_running` while an update of an agent's CLI runs (a restart would cut it off mid-install) |
| `set_remote_access` | `allowed` | Turns Allow remote access on or off for the desktop application's daemon (see "Remote access" below), as Settings does, apart from browser access. Answered with `ack` once it has taken effect, and broadcast as `remote_access_updated`, also when the owner socket or pipe could not be opened. Refused with `remote_access_unavailable` where `snapshot.remote_access` is null or the daemon is the server form's, and with `remote_access_refused_to_browser` on a connection the owner key opened. Not offered to the agents' settings tools, and carried by no configuration export |
| `set_browser_access` | `allowed` | Turns Allow browser access on or off: whether the daemon serves the browser at its loopback browser port (see "Remote access" below), apart from remote access, as Settings and `octoboardd browser on` / `off` do. Answered with `ack` once it has taken effect, and broadcast as `remote_access_updated`, also when the port could not be opened. Turning it off closes the port and every connection made through it, and nothing else. Refused with `remote_access_unavailable` where `snapshot.remote_access` is null or its `browser_port` is, and with `remote_access_refused_to_browser` on a connection the owner key opened. Not offered to the agents' settings tools, and carried by no configuration export |
| `rotate_owner_key` | — | Replaces the owner key, as `octoboardd address --rotate` does: every connection the old key opened is closed. Answered with `ack`, and broadcast as `remote_access_updated` with the new address. Refused with `remote_access_unavailable` where `snapshot.remote_access` is null or neither `state` nor `browser_state` is `serving`, and with `remote_access_refused_to_browser` on a connection the owner key opened |
| `set_remote_access_port` | `port` (1–65535; 0 does not read as a request) | Sets the loopback port the daemon serves the browser at on Windows and macOS, and in the server form (`remote_access.browser_port`, see "Remote access" below). Takes effect at once: while browser access is on, the old port is let go, every connection made through it is closed and the new port is listened on, a port already in use being said as `browser_failure`. Answered with `ack`, and broadcast as `remote_access_updated`. Refused with `remote_access_unavailable` where `snapshot.remote_access` is null or its `browser_port` is, and with `remote_access_refused_to_browser` on a connection the owner key opened. Not offered to the agents' settings tools, and carried by no configuration export |
| `update_agent_cli` | `agent` | Updates the agent's installed CLI with the command its install method names, run in the background for at most ten minutes; sessions of the agent that run keep their process, and sessions started afterwards use the new version. Answered with `ack` once the update has started; its progress and outcome follow as `agent_cli_status_updated` (`update`). The daemon never does this on its own. Refused: `agent_not_added`, `provider_unsupported` (`operation` `cli_update`: the agent's provider knows no way to update its CLI), `agent_not_installed`, `shell_environment_timeout`, `agent_cli_update_unsupported` (the install is not recognised, or the tool that updates it, `npm` or `brew`, is not on the shell's `PATH`), `agent_cli_update_running`, `daemon_shutting_down` (the daemon has begun to shut down, or a planned restart has been accepted: no update is started) |
| `use_reset_credit` | `agent` (the provider the credit is of; one whose `capabilities.reset_credits` is true), `account?` (an account id; absent or null is the agent's default account) | Uses one of the account's rate limit reset credits, for a user who confirmed it; nothing else in the daemon, no MCP tool and no automatic account switch ever does. The credit is the first the held reading lists (`reset_credits`, which expires first), or the one the provider picks when the reading holds no details. The provider's CLI is run as a reading runs it, with a fresh idempotency key (for Codex, `codex app-server` with `account/rateLimitResetCredit/consume`; see "Plan quota" in `docs/agent-cli-reference.md`). Answered with `reset_credit_used` once the provider has answered. The account's quota is read again after every run of the CLI, a failed one included, since a credit may have been used though the answer did not arrive. Refused: `provider_unsupported` (`operation` `reset_credit`: the agent's provider offers no reset credits), `unknown_account` (not an account of the agent), `agent_not_available`, `shell_environment_timeout`, `binary_not_found`, `reset_credit_not_signed_in`, `reset_credit_in_progress` (a use on this account is running), `daemon_shutting_down`, `reset_credit_timed_out`, `reset_credit_failed` |
| `read_account_mcp_inventory` | `agent`, `account?` (an account id; absent or null is the agent's default account), `refresh?` (default false) | Reads the MCP servers and platform connectors of the account through the agent's own CLI and answers with `account_mcp_inventory_read` once it has answered; it connects to every server, so it can take up to a minute and a quarter (Claude Code checks the sign-in for up to 15 seconds before listing for up to 60; Grok Build lists for up to 15 seconds, then diagnoses for up to 60). `refresh` asks the agent to refetch what it caches (Codex's Apps) instead of reading what it holds; Claude Code and Grok Build have nothing to refetch, so `refresh` changes nothing for them. A request for an account that is already being read joins that reading and gets the same inventory, whatever its `refresh`. Nothing the account holds is written. Refused with `unknown_account` (not an account of the agent) and with `provider_unsupported` (`operation` `mcp_inventory`) for a provider without `capabilities.mcp_inventory`; every other failure is the inventory's `unavailable`. See "Account MCP inventory" below |
| `refresh_account_quotas` | `agent?`, `account?` | Answered with `ack` at once. Re-reads the plan quota of the accounts it selects whose last attempt is older than the polling interval (five minutes, longer for an account that keeps failing), and also those whose last attempt is over 30 seconds old and which hold no windows because the account is not signed in or has no quota to report (a sign-in done outside Octoboard shows up at once): `agent` limits it to one agent's accounts, `account` (an account id) to that one account, and with neither it covers every account of every available agent, leaving out the accounts turned off (`set_account_disabled`) unless a session is running on one. An `account` that does not exist or belongs to another `agent` is refused with `unknown_account`. Each reading that finishes follows as `account_quotas_updated`; any other account that is not due, or whose reading is already running, is left alone. See "Account quotas" below |
| `export_configuration` | `console?`, `consoles?` (`one`\|`all`\|`none`), `projects?`, `settings_sections?`, `include_accounts?`, `include_paths?` | Answered with `configuration_exported`: the configuration document (see "Configuration export" below) holding the regions chosen. `consoles` says which consoles and projects: `one` (the console `console` names), `all` or `none`; absent it is `one` when `console` is given and `all` otherwise, and `console` is read for `one` alone. `projects`, read for `one` alone, lists the ids of that console's projects to export: absent is every one of them, an empty list none (the console is still exported), and an id that is not a project of that console is refused with `unknown_project`; a daemon that reads it says so with `host.export_projects` (see `snapshot`). `settings_sections` lists the sections of Settings whose application settings are in it (`general`, `appearance`, `git`, `agent_behavior`, `keyboard_shortcuts`, `cleanup`; the Agent accounts section is `include_accounts`), written under one `settings` region that exists exactly when the list is not empty; absent it is every section when every console is exported and none otherwise, and a section listed twice counts once. The daemon writes the keys it holds of each section (General: `interface_language`, when it holds one, `resume_sessions_on_start`, `keep_awake`, `keep_awake_when` and `auto_close_idle_shell_terminals`; Appearance and Keyboard shortcuts: none, so the region may be empty and the client adds the rest). `include_accounts` says whether the account structure is, never a credential; absent it is false. Each region is independent of the others. A request that would export nothing (`consoles` `none`, no sections, no accounts) is refused with `export_empty`, `consoles` `one` without a `console` with `field_required`, and a `console` that does not exist with `unknown_console` rather than answered with an empty document. `include_paths` is a bool, true when absent; false exports each project's `path` as its last segment alone and drops a `remote_url` that cannot be cloned from (see "Configuration export"); it never touches the accounts, whose directories are always written. A read of what is stored: it runs no `git` and touches no session |
| `inspect_configuration` | `document` | Answered with `configuration_inspected`: for each project of the configuration document `document` (see "Configuration import" below) the directories it could be placed in on this machine, for each account reference that matches no account here (an account the document's accounts would create is listed too; the client tells them apart from `accounts`), and, when the document carries accounts, what importing each of them would do. Changes nothing and runs no `git`. Its existence checks of paths together have a 15 second deadline; a project whose check did not come back in that time is offered nothing. A document that is not a configuration document, is of a version this daemon does not read, or cannot be read is refused with `configuration_not_recognised`, `configuration_version_unsupported` or `configuration_unreadable` |
| `import_configuration` | `document`, `resolutions?`, `apply_settings?`, `apply_clone_dir?`, `apply_accounts?`, `apply_agents?`, `account_resolutions?`, `apply_consoles?`, `import_id?`, `settings_versions?` | Answered with `configuration_imported`: creates a new console for each console of `document` and associates each project with the directory its entry in `resolutions` chooses (see "Configuration import" below). A project with no entry is left out. The document is refused as `inspect_configuration` refuses it, and a resolution that names a console or project the document does not have, names one twice, or chooses a `directory` that is neither an absolute path nor starts with `~/`, is refused with `import_resolution_invalid`; all of that before anything is created, as is anything `create_console` would refuse of a console of the document (an avatar that is not an image, say). `apply_settings` (a list of sections as for `export_configuration`; absent or empty applies none, a section listed twice counts once) also applies the document's application settings of those sections only; listing a section the document does not carry (none of its keys present) is refused with `import_settings_missing` (`section` in its params), before anything is created. `apply_clone_dir` (read only when `apply_settings` lists `git`; absent means true) says whether the document's default clone directory is applied with them: false keeps this machine's own, and the reply carries no `clone_dir_applied`. `apply_accounts` (absent means false) also creates the document's accounts, before the consoles, so their references bind to them; asking for them of a document that carries none is refused with `import_accounts_missing`, before anything is created. `apply_agents` (read only with `apply_accounts`; absent means every agent the document carries something for: an agent entry, a place in `added_agents`, or provider settings or tags) limits the accounts' part to those agents (a list is deduplicated): an agent not listed is not appended to the added agents, its default account's name and flag are not applied, none of its accounts is created or reused (a console or project reference to one falls back exactly as one to an account left out does, unless an account of that name exists on this machine already), and its provider settings and tags are not applied; the three Agent accounts switches apply whichever agents are listed. Listing an agent the document carries nothing for is refused with `import_agent_missing` (`agent` in its params), before anything is created, and the reply (`accounts.agents_added`, `accounts.agents`, `accounts.agent_settings_applied`) holds only what was applied. `account_resolutions` (read only with `apply_accounts`) are `{ agent, account, directory? \| leave_out? }` entries, `account` being the index among the document's accounts of that `agent`: it gives the account another `directory` (absolute or starting with `~/`) or leaves it out (`leave_out: true`). One that names an account the document lacks, names one twice, gives both or neither of the two choices, or gives a malformed `directory` is refused with `import_resolution_invalid` (`agent` and `account` in its params), before anything is created. `apply_consoles` (absent means true, so a client that never sends it keeps importing the consoles) says whether the document's consoles and projects are created at all; false creates no console or project, and `resolutions` are not read (one naming a project the document lacks is no refusal), so only the accounts and the settings asked for are applied and `consoles` in the reply is empty. A project or account that cannot be created after that is not an error of the request (see "Configuration import"). `import_id` (a token of the client's own choosing) names the import in the `configuration_import_progress` events broadcast while it runs; absent means none are sent. `settings_versions` (the `settings_versions` of the `configuration_inspected` reply the client previewed with) checks the import's settings writes: see "Checked writes". |
| `get_project_source` | `project`, `slot?`, `asked_by_person?` | Where the project's files are read from: its resolved directory and, when it is inside a Git repository, the repository, the worktree holding it, its place in that worktree and every worktree of the repository, that one included. Answered with `project_source`. A browse request: see "Browsing a project" below for the rules every browse request shares (`slot`, budgets, its own outbound queue) |
| `list_project_dir` | `project`, `path`, `worktree?`, `slot?`, `asked_by_person?` | Lists one directory of the project's files on disk, `path` being a wire path relative to the project's directory (empty for the directory itself). With `worktree`, the same place in that worktree of the project's repository is listed instead. Answered with `project_dir`. A browse request |
| `search_project_files` | `project`, `query`, `include_ignored?`, `slot?`, `asked_by_person?` | Searches file names recursively beneath the project's directory, including unopened subdirectories. A trimmed, case-insensitive basename substring, not a path expression. Files Git ignores, and ignored folders with all beneath them, are left out unless `include_ignored` (absent means false) is true — see "Searching file names". Answered with `project_file_matches`. A browse request |
| `search_project_content` | `project`, `search`, `query`, `match_case?`, `whole_word?`, `regex?`, `file_mask?`, `include_ignored?`, `directory?`, `slot?`, `asked_by_person?` | Searches the contents of the project's files, or of those under `directory` (a wire path of a directory in the project), streaming what it finds — see "Searching file contents". `search` is the client's name for this search, which every event of it carries, at most 256 bytes. `query` is literal text unless `regex` is true, when it is a regular expression in the syntax of Rust's `regex` crate (which differs from JavaScript's); `match_case` and `whole_word` (absent means false) narrow it. `file_mask` is comma-separated globs a file must match one of, a glob starting with `!` leaving the files it matches out (see "Searching file contents" for how a glob matches). Answered with `ack` once the search has started, then `project_content_matches` in batches and one `project_content_search_ended`; once acknowledged it is never answered with an `error`. Refused before the `ack`: `limit_exceeded` (`limit` `search_name`: a `search` over 256 bytes; `limit` `pending_requests`: too many browse requests outstanding), `unknown_project`, the refusals of the project's directory that `list_project_dir` gives (`source_unavailable`, `worktree_unavailable` and the like), the refusals of `list_project_dir` for `directory` (`invalid_path`, `outside_scope`, `file_not_found`, `permission_denied`), `unsupported_file_type` for a `directory` that is not a directory, or (`file_type` `symlink`) has a symbolic link on its path, `invalid_search_pattern`, `invalid_file_mask`, and `request_superseded` for one a newer request in its slot replaced before it started. A browse request |
| `read_project_file` | `project`, `path`, `worktree?`, `from?`, `slot?`, `asked_by_person?` | Reads one file of the project, `path` being a wire path relative to the project's directory. `from` picks the content: `{"kind":"live"}` (the default) the file on disk, `{"kind":"index"}` the blob staged for it, `{"kind":"branch","branch":…}` the blob at a local branch's tip, `{"kind":"commit","commit":…}` the blob in a commit given by its full id. With `worktree`, the disk and the index read are that worktree's. Answered with `project_file`. A browse request |
| `read_path_link` | `project?`, `path`, `slot?`, `asked_by_person?` | Reads the file a path `probe_path_links` found, resolved again by the rules of `open_path_link` (the project's roots looked up afresh): a file of the project, of a temp root or anywhere else on the host, whatever its type, a launchable one included, since reading launches nothing. A folder is `unsupported_file_type`. `path` is the path as the terminal showed it. Answered with `path_link_file`; refusals and `file_not_found` are those of `open_path_link` bar its `viewer_only` and package refusals, and the read's own are those of `read_project_file` on a live file (`limit_exceeded` `file_bytes`, `source_changed`, `unsupported_file_type`). A browse request, with the slot, budgets and cancellation of `read_project_file` |
| `read_file_range` | `file`, `offset`, `length`, `version?`, `slot?`, `asked_by_person?` | Reads at most 1 MiB of a live file from `offset`, for a client that copies a file in parts. `file` is `{"kind": "project", "project", "worktree?", "path"}`, which reads the live file as `read_project_file` does, or `{"kind": "path_link", "project?", "path"}`, which resolves it as `read_path_link` does (the project's roots as `probe_path_links` finds them, reused for a few seconds, so that a copy of hundreds of parts does not run `git` for each). Every part resolves the file again and opens it refusing links, so a file that became a link, a folder or a path outside the scope fails as the read it mirrors does. `length` over 1 MiB is answered with 1 MiB. `version`, the one an earlier part reported, makes a file now at another version, or one that changes while the part is read, `source_changed`: every part of a copy is pinned to the version the first saw. There is no limit on the file's size. Answered with `file_range`. A browse request, with the slot, budgets and cancellation of `read_project_file` |
| `read_reply_part` | `reply`, `offset`, `length?` | Reads the part from `offset` of a reply the daemon holds for this connection after answering a browse request that carried `part_bytes` with a `reply_part` (see "Reading a reply in parts"); `reply` is the handle that part named. `length` defaults to that request's `part_bytes` and is cut and raised as it is. Answered with `reply_part`, from the room the held reply keeps, served in the order asked for, one at a time: it waits while an earlier part of the same reply is still being written. Refused with `reply_part_unavailable` for a reply no longer held, `request_superseded` for one a newer request in its slot released, `limit_exceeded` `pending_requests`, and `limit_exceeded` `reply_bytes` when not one byte of the part fits the room (a request `id` larger than the room). Carries no slot of its own |
| `list_project_changes` | `project`, `worktree?`, `slot?`, `asked_by_person?` | Lists the uncommitted changes of the worktree holding the project's directory — or, with `worktree`, of that worktree of its repository — that touch the project: staged, unstaged, untracked and in conflict. Answered with `project_changes`. A browse request |
| `read_project_change` | `project`, `worktree?`, `change`, `slot?`, `asked_by_person?` | Reads one of those changes for its diff: `change` is `{group, old, new}`, `group` being `staged`, `unstaged` or `untracked` and each side `{"state":"present","path":…}`, `{"state":"absent"}` or `{"state":"out_of_scope"}` as the listing gave it. Answered with `project_change`. A browse request |
| `list_project_branches` | `project`, `slot?`, `asked_by_person?` | Lists the local branches of the project's repository, each with the object id its reference names: the commit at its tip, and the remote-tracking branch to compare it with when the repository has one. Answered with `project_branches`. A browse request |
| `compare_project_branches` | `project`, `left`, `left_remote?`, `left_empty?`, `right`, `slot?`, `asked_by_person?` | Resolves local branches `left` (the base) and `right`, each a branch name as a wire path, to the commits at their tips (`left` is a remote-tracking branch, named below `refs/remotes/` such as `origin/main`, when `left_remote` is true; with `left_empty`, `left` is ignored and the comparison is against the empty tree), finds the commit they forked at (their merge base), and lists the changes from that commit to `right`'s tip that touch the project, as `git diff left...right` does. Two branches with no commit in common are refused with `no_merge_base` (`no_merge_base_shallow` in a shallow clone). Answered with `project_comparison`. A browse request |
| `read_project_comparison_change` | `project`, `left`, `right`, `base`, `change`, `slot?`, `asked_by_person?` | Reads one change of a comparison for its diff: `left` and `right` are the comparison's `{branch, commit}` and `base` its merge base commit, as its reply gave them, and `change` is `{old, new}`, each side as in `read_project_change`. Answered with `project_comparison_change`. A browse request |
| `read_project_change_bodies` | `project`, `worktree?`, `change`, `old`, `new`, `slot?`, `asked_by_person?` | Reads the whole bodies of the two sides of a change `read_project_change` made a patch of, so a client can show the lines the patch left out. `change` is as in `read_project_change`; `old` and `new` are the versions that reply reported for its sides, `{"state":"present","source":…}` with the side's `source` as the reply gave it, or `{"state":"absent"}`. Answered with `project_change_bodies`. A browse request |
| `read_project_comparison_change_bodies` | `project`, `left`, `right`, `base`, `change`, `old`, `new`, `slot?`, `asked_by_person?` | The same for a change of a comparison: `left`, `right`, `base` and `change` are as in `read_project_comparison_change`, `old` and `new` as above. Answered with `project_comparison_change_bodies`. A browse request |
| `list_project_commits` | `project`, `base`, `tip`, `slot?`, `asked_by_person?` | Lists the commits reachable from `tip` and not from `base`, both full commit ids — a comparison's right commit and its merge base, or, for a comparison from the empty tree, the empty tree's id, which lists every commit reachable from `tip` — newest first, each with its changes against its first parent that touch the project. Answered with `project_commits`. A browse request |
| `read_project_commit_change` | `project`, `commit`, `parent?`, `change`, `slot?`, `asked_by_person?` | Reads one change of a commit for its diff: `commit` and `parent` are as the commit list gave them (`parent` null or left out for a commit with no parent), and `change` is `{old, new}`, each side as in `read_project_change`. Answered with `project_commit_change`. A browse request |
| `read_project_commit_change_bodies` | `project`, `commit`, `parent?`, `change`, `old`, `new`, `slot?`, `asked_by_person?` | The same as `read_project_change_bodies` for a change of a commit: `commit`, `parent` and `change` are as in `read_project_commit_change`. Answered with `project_commit_change_bodies`. A browse request |
| `open_session` | `console_id`, `project_id?`, `agent?`, `account?`, `model?`, `effort?`, `compatibility?`, `task?`, `title?`, `bound_to?`, `resume_agent_session_id?`, `terminal_appearance?` | Omit `project_id` for a console session; a console may hold any number of them at once. `agent` chooses the session's agent; absent takes the project's default, else the console's `project_session_agent`, else its `default_agent`. A console session has no project, so absent takes the console's `default_agent`. The choice is recorded on the session and retained on resume and account switch. `account` is the account the session's agent reads, by id: absent leaves it to the project's reference for the session's agent, else the console's, else the agent's default account; an explicit `null` chooses the default account outright, whatever the project or console refers to. An id that names no account of the session's agent is refused with `unknown_account`. `compatibility` is an object of the agent's compatibility switches to `true`, `false` or `null`: the session holds its own value for a switch (winning over its project's, its console's set and the agent's value in `Settings.provider_settings`, read at every launch of the session like the model), and `null` or a switch left out leaves it following; an unknown switch is refused as `unreadable_request` and nothing is opened. `model` and `effort` independently override the session's launch settings: absent inherits the project's current value, else the console's project session value (the console's console session value for a console session), an explicit `null` or blank string leaves the choice to the agent, and a string pins that trimmed value. Overrides are recorded on the session and reused on resume and account switch. For a console session, `title` supplies a custom title; absent or `null` uses the console's current name. `bound_to` names the session this (project) session should report to; absent means none. Ignored for a console session, which is always independent. A `bound_to` that names neither a console session of `console_id` nor a project coordinator of `project_id` (see `Session.bound_to` below) is refused with `unknown_session`; a project worker is refused as a parent, so bindings are never more than two levels deep, and so is a session still `starting`, since a launch that fails deletes its session whatever is bound to it, and an archived session, since reports to it are refused and an archived session never has a session bound to it outside the archive. The new session's `role` follows its parent: `coordinator` under a console session, `worker` under a project coordinator, and `coordinator` with none. A `model` or `effort` that is a non-blank string is checked as in `update_project`, against the account the session will use, or the agent's default account; a blank `title` is read as absent. `resume_agent_session_id` is the agent's own id of a conversation started outside Octoboard (the one `--resume` takes), which the new session continues instead of starting one; the session is recorded with that id and as having a conversation, so a relaunch before its first prompt resumes it too. Trimmed, blank reads as absent. Only a project session takes one (`resume_for_console_session` otherwise), never together with `bound_to` (`conflicting_fields`); it must be a UUID (`resume_id_invalid`; stored lowercase and hyphenated whatever the case or form it was sent in), recorded as the agent's id by no session of any state (`conversation_in_session` for one of the same project, `conversation_outside_project` for any other, a console session included; checked again once the session is recorded, so a request that raced it is refused too), A record of it not found in the directory of the account the session will use, the pinned one or else the default account's from the launch's shell environment, is no refusal: a record not found proves nothing, since a release of the agent's CLI may keep its records elsewhere, so the session opens, the agent's own resume says whether the conversation is there, and the session is told with the standing `conversation_record_not_found` notice (`conversation_to_resume_not_found` is no longer raised). Every other refusal is before anything is recorded or launched. The reply (`session_opened`) comes as soon as the session is recorded and broadcast with `status` `starting`, before its agent process has been launched, which can take seconds; the launch goes on in the background, and starts only once the reply has been queued to the client, so a client never sees the session deleted before it has been told of it. When it succeeds the session moves to `working` (a `task` was given, and the launch started with it as the agent's prompt) or `idle` (a `task` the agent takes as its first message instead, as some agents always do, any does with one too long for its command line, and any does on Windows when its launch program is a script launcher such as a `.cmd` shim, moves it on once written; see "The first task" in `docs/product/launching-agents.md`), as a `session_upserted`, unless the agent's own first hook has moved it on already. A `task` that is nothing but whitespace once its control and invisible characters are removed is read as absent. A `task` given together with `resume_agent_session_id` is the instruction that resume starts with, not a new session's first task: for an agent that takes the instruction of a resume as its launch prompt (Claude Code) the launch starts with it and the session moves to `working`, unless the command line cannot take it (too long, or a script launcher on Windows) and it is the session's first message instead; for every other agent it is queued and written into the session as a message once the agent can take one, and the session moves to `idle` until then. When it fails the session is deleted again (`session_deleted`) and a `launch_failed` `session_notice` says why; an `error` is never the reply to a launch that failed after the reply. Every refusal that can be known beforehand still comes as the reply's `error`. A `starting` session has no process: its terminal stream behaves as that of a session without a process, and `archive_session` on it stands (the process is ended as soon as it is up), while `delete_session`, `resume_session` and `switch_session_account` are refused. The sessions an agent or a session request opens (the `open_session` tool, an approving `answer_session_request`) are answered once the launch has settled instead, with its own error on failure. `terminal_appearance` is `light` or `dark`, the appearance the asking client's window has resolved to, sent so a Grok Build launch matches that terminal and so the terminal answers its program's colour queries with the matching theme until a client reports a display (see the terminal socket's "Display"). Absent — a session an agent opens, a session request, or a client that sends none — leaves Grok following the operating system and the colours to the daemon's last reported display, else the dark theme. It is not recorded on the session. |
| `resume_session` | `session`, `terminal_appearance?` | Relaunches an `interrupted` or `archived` session through the agent's own resume mechanism, re-injecting everything. A session bound to an archived parent (a console session, or a project session that started it) relaunches its archived parents first, level by level from the topmost down — for a session bound to an archived project coordinator whose console session is archived too, the console session, then the project coordinator — stopping at the first parent that is not archived; a parent that is only `interrupted` is left alone. Before anything is relaunched, the session and each parent about to be relaunched are looked up in the agent's own records, in the session's own account only (a copy left in another account does not count). A record is proven gone only with a witness: the record is missing from every place it is looked for, and, since the daemon started, a record written by a running launch under the version of the agent's CLI now installed for the session's account was recognised (found by the same search, written while that launch ran). A release that moved or renamed its records has no witness until a session on it writes one, and a record missing proves nothing before; an agent whose records are rows of its own listing needs none. A session whose conversation record is proven gone is refused with `conversation_unresumable` and nothing is relaunched; an archived parent whose record is proven gone is relaunched into a fresh conversation instead (a new agent session id, `has_conversation` false until its first turn; what is left of the old conversation's records in the agent's directories stays where it is) and the session is resumed as usual. A record that cannot be proven gone is not a refusal (an account directory that cannot be read, or that holds no records directory at all, included): the launch goes on, resuming with the agent's own resume option, and applies its own refusals, `config_dir_unreachable` for a pinned account directory that is gone. A record looked for in every place and not found, with no witness, is the one such case the session is told of (`conversation_record_not_found`), on the session and on an archived parent relaunched as such. A Codex session whose rollout sits only in the account's `archived_sessions/` has `codex unarchive` run first, under the session's account: the session's own rollout before any parent is relaunched (`provider.codex.unarchive_failed` when it fails, the whole group left as it was), an archived Codex parent's just before its own relaunch (a failure there is that parent's own refusal, below). If a parent cannot be relaunched the whole request fails with that parent's own refusal: parents already relaunched stay up, and the rest, the session included, stay as they were. Resuming a parent relaunches nothing bound to it, and no other session bound to the same parents is relaunched. `terminal_appearance` is as in `open_session`, and applies to this relaunch only; an archived parent relaunched on the way is launched as without one (see `open_session`) |
| `archive_session` | `session`, `force_remove?`, `keep?`, `keep_process_ids?` | Ends the process and archives the session. This user control request also ends and archives every unarchived session under it: those bound directly to it, and those bound to its project coordinators, including manually bound sessions and descendants reached through an archived coordinator. The deepest descendants are archived first, then their parents. Already archived sessions keep their archive timestamps; unrelated sessions are untouched. All locks are checked before any session is changed; a locked session anywhere in the group refuses the request with `session_locked`. A session still launching is archived immediately and its process ends as soon as it comes up. Agent tools and reports keep their separate safeguard: they refuse a parent archive with `session_has_running_sessions` while a descendant has a process or launch claim. Once the processes of the sessions it archived have ended, the branches and worktrees bound to them are removed as "Branches and worktrees bound to a session" below says, together with the ones `force_remove` (absent means none) names; the reply does not wait for that. Then every client is told, as `session_branches_not_removed`, of what is still there except, unless `force_remove` names it, a branch checked out in a worktree that stays or a project's folder, and what `keep` names in the state it stands in. `keep_process_ids` (absent means none) are the ids of process trees (see "Process trees") the user chose to keep running: they are made the user's before the processes are ended (a console session's trees are not: it keeps nothing, so an id naming one is logged and the tree stopped), so the end of the session does not stop them; they stay kept even if the archive is then refused, for instance with `session_locked`. An id naming a tree that cannot be kept (`keepable: false`) refuses the archive before anything is kept or ended, with the error of its reason (`process_shares_agent_console` or `process_in_agent_command_group`), as `keep_processes` is refused. Every process attributed to the session's launches that is not kept is stopped as the sessions' processes end (see "Process trees") |
| `switch_session_account` | `session`, `account`, `terminal_appearance?` | Moves the session to another account of its own agent: ends its process the way `archive_session` does (and archives nothing — the session reads `interrupted` while the process is down), copies the session's conversation into the target account's directory, records the account and directory on the session, and relaunches it the way `resume_session` does, with every launch refusal applying unchanged. `account` is required: an id, or an explicit `null` for the default account, whose directory is resolved once from one login-shell snapshot that both the copy and the relaunch use (an absent `account` is `field_required`). The record is found by name under the root where the agent keeps its records (for Codex a rollout compressed to `.jsonl.zst` counts too, and is copied as it is). Once the process is down, what the agent keeps beside the record is added: for Claude Code the conversation's `projects/<slug>/<id>/` directory and `file-history/<id>/`, where they exist; for Codex, every rollout of the thread (its first rollout and, when a turn was reverted, each later history segment; the located record is the chain's head) — a Codex subagent's rollout, named by its own id, is left behind. Each item is copied to the same path relative to the config directory, creating the directories in between and replacing an earlier copy; the originals stay. For Codex, once the items are in place the target's database (`state_<n>.sqlite` in its directory, or where its `config.toml` `sqlite_home` or the launch environment's `CODEX_SQLITE_HOME` puts it) has its `threads` row of the session updated to name the carried head where the row leads to another file (`rollout_path` only: Codex resumes the rollout the row names, and would follow an older one; a `state_<n>.sqlite` that links to a file counts); it is the only write to the agent's own state besides the copy, and it is `relocation_failed` (the conversation is already copied by then, and the message says so) when where the database is cannot be determined (an unreadable or invalid `config.toml`, a relative `CODEX_SQLITE_HOME`, a directory that cannot be listed) or it cannot be written to or stays busy for 5 seconds; a `~` in `sqlite_home` is the launch environment's `HOME`. The items are built and size-checked in a transient `.octoboard-switch` directory at the target's root and put in place together: if one fails, those already placed are removed and the earlier copies put back. The directory is removed again, except when an earlier copy could not be put back, in which case it holds that copy until the daemon next starts or the session is next switched into that account. A session with no conversation (`has_conversation` false) has nothing to copy, and the switch records the account and relaunches into a fresh conversation. Answered once the relaunched process has stayed up for a few seconds; an `error` answer means the session is on the account it had, and the `session_upserted` events that put it back there (recording it interrupted when the relaunch did not come up) were sent before that answer. Refused, with nothing recorded and the process left running: `session_already_starting` / `session_already_running` while a launch, resume or switch of it is under way, `session_archived`, `session_already_on_account`, `unknown_account` for an id that names no account of the session's agent, `provider.grok.home_not_initialized` for a Grok Build target that was never run against (checked before anything is copied into it), `account_sharing_in_progress` while a change of the sharing of the session's account or of the target runs, and `conversation_not_found`. Refused after the process was ended, with nothing copied or recorded: `session_did_not_stop`. The session stays claimed against a resume or another switch until the answer is sent. Once the process has been ended and the conversation is being moved: `relocation_failed` when the copy does not complete, the launch's own refusals (`config_dir_unreachable`, `directory_unreachable`, `binary_not_found`, …) and `switch_did_not_come_up` when the relaunched process ends at once — each leaves the session `interrupted` on its previous `account_id` and `config_dir`, with the conversation in both directories. What the session's process started is carried over to the relaunch, and the trees that no longer run once the process is down are named to the relaunched session (see "Process trees"). `terminal_appearance` is as in `open_session` |
| `set_session_model` | `session`, `model?`, `effort?`, `compatibility?`, `reapply?`, `terminal_appearance?` | Changes the session's model and reasoning effort, which become its own overrides: each is as in `open_session` (absent keeps what the session has, an explicit `null` or blank string leaves the choice to the agent, a string pins that trimmed value), `compatibility` is applied the same way (a switch left out is kept, `null` goes back to following, a boolean holds it), and at least one of the three is given (`field_required` otherwise, with `field` `model`); a change of a switch restarts a running session like one of the model. They are checked against what the session's agent offers under the session's own account, as `open_session` checks them (`invalid_launch_setting`). One mechanism serves every agent: a session with a running process (`working`, `waiting_user`, `dormant` or `idle`) has it ended the way `archive_session` ends it (and archives nothing), the values recorded, and is relaunched on the same account the way `resume_session` relaunches it, resuming its conversation (a session with no conversation yet starts a fresh one), with every launch refusal applying unchanged. A turn the restart cut off, or one that had stopped on the plan's usage limit, is continued as after `switch_session_account` (the relaunch is given the same prompt to continue, decided from the agent's record in the same way); otherwise the session comes back `idle`, any turn in progress cut off, and a prompt its agent was waiting on ended with the process. The process trees its process started are carried over to the relaunch as for `switch_session_account`, and kept under the session's project when the restart fails after it ended the process; the trees the restart ended anyway are named to the relaunched session as for `switch_session_account` (see "process trees" below). A session with a running process is shown `starting` to every client from the moment the change claims it, before the checks that take time (the values against the agent's catalogue, the shell snapshot), until the answer (each change announced with a `session_upserted`, and a `snapshot` carries it), so a change that is then refused shows it `starting` only while those checks run; meanwhile the session stays claimed against a launch, a resume, a switch or another change. Once the process is down, the `observed_model` and `observed_effort` its records showed are cleared, and only what the agent records after the relaunch fills them again (see `Session.observed_model`). Answered with `session_model_set` once the relaunched process has stayed up for a few seconds. An `interrupted` session has the values recorded for its next resume and is not launched; the `observed_model` and `observed_effort` its records showed are forgotten, as for a restart, since the values recorded are the ones its next launch takes. A request giving values the session already has (an absent one counting as its own) is answered at once with nothing written or restarted, before anything else can refuse it: whatever else claims the session, its status and a change of its account's sharing are not looked at, only `unknown_session` and `session_archived` refusing it. The exception is a change of the session's model that is already under way, since it may still put the old values back: the request then goes on to claim the session and is refused with `session_already_starting`. The other exception is `reapply` (boolean, absent is `false`), which a client sends for a session whose records show it running other values than it holds (the `observed_model` and `observed_effort`, from the agent being switched inside): values the session already has are then treated as a change. A session with a running process is restarted exactly as a change restarts it (the same claim, refusals, relaunch and `restarted` answer), its stored choices left as they are, so the process comes back on them; an `interrupted` session has them recorded again and is answered `recorded`, with the `observed_model` and `observed_effort` forgotten as a restart forgets them. With values that differ `reapply` changes nothing more. The MCP tool has no such argument, since only the user's own confirmation in the window may force a restart: an owner repeating values a session holds never cuts its turn. Refused otherwise, with nothing changed: `unknown_session`, `session_archived` (an archived session is reopened with other values by the `resume_session` tool), `session_already_starting` while it is being launched, resumed, switched, handed off, restarted for this or for a change of its account's sharing, having its branches transferred or its owner changed, `account_sharing_in_progress`, and `invalid_launch_setting`. Refused after the process was asked to end, with nothing recorded: `model_change_did_not_stop`. Once the process is down, the launch's own refusals and `model_change_did_not_come_up` (the relaunched process ended at once) leave the session `interrupted` with the model and effort it had, the `session_upserted` events that say so sent before the answer. The user's request is not refused for a session waiting for the user (the MCP tool's is: see the Octoboard MCP tools). `terminal_appearance` is as in `open_session` |
| `handoff_session` | `session`, `agent`, `account?`, `model?`, `effort?`, `compatibility?`, `terminal_appearance?` | Hands the session off to a new session of another agent, which takes its whole place: the same kind (project or console), project or console, coordinator or worker role and parent session; its created name is the original's displayed name (task title｜created name, or the created name alone under the rules in "Displayed names" in `docs/product/session-titles.md`); the branches the session is responsible for name the new session instead; every session the original owns, archived ones included, is bound to the new one. The conversation does not move (the agents' records cannot resume one another): the new session starts without a task, and after the move and archive its first automatic message is one complete work prompt giving the path of a handoff package built from the original's records (`docs/product/handing-off-sessions.md`, section "The handoff package"), telling it to read the whole package and any earlier packages first, and listing its final responsibilities (the sessions it owns with their status, those still at work flagged as reporting to it now); the package lists the background tasks the original left running, when it was waiting for instructions with any, with a note that they may have stopped with the original's process; the original's own brief is not kept anywhere, so it is not repeated (the package holds the conversation, whose first user message is that brief). `agent` is required; `account`, `model`, `effort` and `compatibility` are as in `open_session`, applied to the receiving session and its agent; switches left out follow its project or console, then its agent setting. Order: every refusal first; then the package is written and the new session started, answered with nothing moved if that fails (the package is removed again); then the binding, the branches and the owned sessions move together; the original is archived, its screen kept as `archive_session` keeps it, and none of the sessions that moved with it. The complete first work prompt is placed ahead of automatic reports arriving during the move and uses ordinary message delivery; no separate handoff-completion message is sent to the receiving session. Each moved session that has a process and the parent (when it has one that is not archived; an interrupted one has the message kept for its resume) are then told. A failed move or archive sends neither the first work prompt nor these success notifications. The original's message queue is held from the moment the handoff claims it: messages for it are accepted and queued, none is written; after the original is archived and the first work prompt is submitted for delivery, the queue (including what was already in its outbox) is forwarded to the new session in order behind that prompt, a handoff that fails before the new session has started writes the queue to the original as usual, and one that fails after the place has moved (the original's archiving failing, say) sends it to the new session. The held queue is kept if the original's process ends meanwhile. Input typed into the original's terminal is held the same way (see `GET /ws/term/:session`). The new session also carries over the original's pinned mark. The package is removed when the new session is deleted, and the daemon removes packages (and half-written files) that name no session at startup. Answered with `session_opened` for the new session; its first work prompt may still be queued under ordinary delivery holds. An immediate refusal to deliver that prompt raises `handoff_messages_dropped` about the receiving session without undoing the completed handoff. Refused, with nothing changed: `unknown_session`, `session_already_starting` (a launch, resume or switch of the original is under way), `session_archived`, `session_working` (the session is still starting, in the middle of a turn, waiting for the user other than at a usage-limit dialog (`at_usage_limit`) or showing its background agents; a session at its prompt, with work running in the background or not, one stopped on its account's usage limit and an interrupted one are allowed, and so is one that owns sessions at work, whose reports follow the binding to the new session), `session_locked`, `handoff_to_same_agent` (the refusal points to `switch_session_account`), `agent_not_available`, `agent_not_added`, `unknown_account` for an account that is not of `agent`, `account_disabled`, `invalid_launch_setting`, and what `open_session` refuses for a project session's parent. Failing after the new session is running — the coordinator's parent relationship no longer applying, or the original's archiving failing — is answered with an `error` that names the new session as `receiving_session`, which stays running; a failed move is a `handoff_move_failed` and a failed archive a `handoff_archive_failed`, each carrying the failure's own code and params. `terminal_appearance` is as in `open_session` and applies to the receiving session's launch |
| `inspect_session_records` | `sessions` | Inspects exactly these session ids and replies with `session_records_inspected`: aggregate `presence` is `present` when any session has a native record, otherwise `unknown` when an id is missing, a native id or account root cannot be resolved, or a listing is unreadable or linked, otherwise `absent`. An empty list is `absent`. Looks where deletion's Trash scan does (see `delete_session`), the default account only where that scan would take from it; Claude subagent directories and Grok session directories count even without a main transcript or usage ledger. This is a fresh inspection, not a promise about a later deletion |
| `read_session_history` | `session` | Replies with `session_history`: what the session's own agent record says the conversation was, for the history view of an archived session. An id with no session is `unknown_session`. It is read fresh from the agent's record (found the way the handoff package finds it, in every account that could hold it, and for a Codex thread that `codex archive` moved out of `sessions/`, in the account's `archived_sessions/`) and nothing is stored. A session that has had no conversation has an empty history. A record that is not found or cannot be read is not an error: the reply carries `unavailable`. Grok keeps only a summary of what came before a compaction, so the history of a compacted Grok session shows the turns since the compaction only |
| `subscribe_session_conversation` | `session`, `limit?` | Starts following the session's conversation on this connection and replies with `session_conversation_subscribed`: the latest page of its entries, the entries the agent is still producing and the `epoch` they belong to. The changes that follow arrive as `session_conversation_changed`, `session_conversation_replaced` and, when the daemon stops following the session, `session_conversation_ended`, on this connection only. Any session may be followed, in any state; an archived one only stops growing. A repeat for a session already followed replies with a fresh latest page. `limit` is the page's size: 50 when absent, at most 200. A connection follows at most 16 sessions (`conversation_subscriptions_exceeded`); an id with no session is `unknown_session`. The connection ending ends the subscription. See "Following a session's conversation" below |
| `unsubscribe_session_conversation` | `session` | Stops following the session's conversation on this connection. Replies with `ack`, also for a session that was not followed |
| `read_session_conversation` | `session`, `epoch`, `before`, `limit?` | Replies with `session_conversation`: the page of entries that ends just before the entry whose `seq` is `before`, for a client scrolling back. `epoch` is the one the client's entries belong to; for any other the page is empty and the reply carries the current `epoch`. The connection must follow the session (`conversation_not_followed`); an id with no session is `unknown_session`. See "Following a session's conversation" below |
| `inspect_session_branches` | `sessions`, `processes?` | Replies with `session_branches_inspected`: the branches and linked worktrees bound to exactly these session ids, as "Branches and worktrees bound to a session" below describes, each with where it stands now. An id with no session is skipped. Runs no `git` when none of the sessions is responsible for a branch. With `processes` true, the reply also carries `processes`: the process trees of those of these sessions that are running whose top has run for at least 30 seconds, what an archive of them would stop (see "Process trees"). This is a fresh inspection, not a promise about a later archive or deletion |
| `list_processes` | `session_id` or `project_id` | Replies with `processes_listed`: with `session_id`, the process trees of the session's current launch; with `project_id`, those of every running session of the project (each tree carries its `session_id`) followed by the project's trees no session owns, which carry none: its leftovers and the trees kept under it (`kept: true`), oldest first. Ports are read when the list is computed. Clients poll it on a timer while they show it; a list of the same session or project computed less than 2 seconds before answers again, unless a `stop_processes` or `keep_processes` through the daemon, or the end of a launch, came in between. A `session_id` of a session that has no process is refused with `session_not_running`; an unknown session or project with `unknown_session` or `unknown_project`. See "Process trees" |
| `list_all_processes` | (none) | Replies with `all_processes_listed`: how many process trees each project and each console session has, and how much resident memory their processes use, in `counts`: one entry per project that has any (`project_id` set, in the order the projects are listed), then one per console session that has any (`session_id` set). A tree is counted under the project of its session, of the directory it was left behind in, or it was kept under; no tree is described. Clients poll it; the daemon reuses one reading for two seconds across every client, until a stop, a keep or the end of a launch clears it, and requests that overlap share one computation. A request waits at most about ten seconds for one already under way, then gets the last counts, or `process_count_timed_out` when there are none. See "Process trees" |
| `stop_processes` | `ids` | Replies with `processes_stopped`: re-verifies each tree id against the ledger (a tree of a launch being followed, a leftover of a local project, or a kept tree) and stops the trees that still qualify; a kept tree stopped is the user's no more. An id that does not, because the tree is gone or was never one, is left out of the reply, not an error. A tree with a process still running once the stop is through is left out of `ids` too, and the process is named in `not_stopped`: one the system refused to end, `access_denied` when for lack of permission (a process of another user, or one running with more rights than the daemon, as an elevated process under a daemon that is not on Windows), or `other` (refused for another reason, or still running after it was killed). See "Process trees" |
| `keep_processes` | `ids` | Replies with `processes_kept`: re-verifies each tree id as `stop_processes` does (a tree of a launch being followed that is not being ended, or a leftover of a local project), and the trees that still qualify become the user's, with everything that descends from them: no session owns them, the daemon never stops them unless a `stop_processes` names them or their project is removed, and `list_processes` of their project lists them with `kept: true` among its processes (the project of the session whose tree it was, or the local project a leftover is in). A console session's tree is not kept, as it belongs to no project, and is left out of the reply like an id that names no tree. Ids that name no such tree are left out of the reply. A tree with a process attached to its agent's own console (listed with `keepable: false`, `unkeepable_reason: "agent_console"`) would end with the session whatever kept it, so a request naming one is refused with `process_shares_agent_console`, keeping none of the trees it names; so is one naming a tree with a process in the process group of a shell command its agent still runs (`unkeepable_reason: "agent_command_group"`), with `process_in_agent_command_group`. See "Process trees" |
| `delete_session` | `session`, `trash_agent_records?`, `only_if_unused?`, `force_remove?`, `keep?` | Removes Octoboard's record of one session and broadcasts `session_deleted`. Refused with `session_not_deletable` unless the session is archived or unused: no turn yet, with no session bound to it, and either independent or opened by the user (`origin` `user`); a session an agent started with `open_session` (`origin` `console`) was dispatched by its parent, which handed it work and expects it to exist, so deleting it would silently cancel that task, and it is archived instead. An unused session that is not archived has its process stopped once its record is gone; a turn landing at the same moment wins and the request is refused. So is a session being launched or resumed right now. Deleting an archived parent (a console session, or a project session that started some) deletes the archived sessions bound to it as well, at both levels — an archived project coordinator among them takes its own archived sessions along — each broadcast as `session_deleted` (a refusal deletes none); deleting an archived child session leaves its parent alone. An archived session whose process is still ending can be deleted; one being resumed right now cannot. Unused sessions' agent records are automatically moved to the system Trash, unless a record of the session holds a prompt the user sent, cannot be read through, or holds a line that was skipped or cannot be told: the session then had, or may have had, a conversation its agent never reported, and its records stay where they are. With `trash_agent_records` (absent means false), used sessions' agent records deleted by the request are also moved to the system Trash after the deletion (recoverable, never deleted outright) — Claude Code's transcript with its subagent directory, Codex's rollout file, Grok's session directory — so the session can no longer be resumed in the agent itself. They are looked for wherever this machine's accounts could hold them, since a session switched to another account leaves its original copy in the old one: the session's own account, every account Octoboard knows of for the agent, and every copy in every Claude project directory. The agent's default account is looked in only for a session on the default account, or on an account sharing the default configuration whose last change of it is complete, whose records live there; a session on any other account never removes anything from the default account's directory, however it is spelled or linked. Only a record named after the session's agent session id the way the agent names it is taken, and the id and any path an agent's hook reported are never trusted beyond that: an id that is not the agent's id shape (a canonical UUID), a record that does not sit at the agent's exact layout depth, one under a linked directory, or a reported path outside the account's records directory, names nothing. A record is left when another remaining session refers to the same agent session id, and one that is missing or whose account location is unknown is skipped. A failure to move one is logged and never fails the request; a process just stopped may still rewrite its transcript afterwards. The project's directory is never touched. `only_if_unused` (absent means false) deletes this session only if it is still unused at the atomic delete; otherwise `session_not_deletable`. Native-record presence does not affect eligibility. This guard never falls back to deleting a used archived session or its group; any native records are moved to the Trash automatically, under the same check of the records. After the deletion the branches and worktrees bound to every session it deleted are removed and reported as for `archive_session`, `force_remove` and `keep` included |
| `delete_archived_sessions` | `console`, `project?`, `console_session?`, `trash_agent_records?`, `force_remove?`, `keep?` | With `project` (which must belong to `console`), deletes every archived session of that project; with `console_session` (a console session of `console`, else `unknown_session`), every archived session bound to it, an archived project coordinator's own archived sessions included, leaving the console session itself; with neither, every archived console session of the console together with the archived sessions under them, at both levels. Naming both `project` and `console_session` is `conflicting_fields`. Broadcasts `session_deleted` for each. A session that stopped being archived meanwhile (a resume got there first) is skipped, not an error. `trash_agent_records` (absent means false) moves the native records of every session this request deleted to the Trash; without it, native records are retained. The branches and worktrees bound to every session it deleted are removed and reported as for `archive_session`, `force_remove` and `keep` included |
| `set_session_locked` | `session`, `locked`: boolean — locks or unlocks a session (locking an archived one is refused with `session_archived`; unlocking is not); broadcasts `session_updated` and replies `ack` |
| `set_session_pinned` | `session`, `pinned` | Pins or unpins a session; broadcasts `session_upserted` |
| `set_session_colour` | `session`, `colour` | Sets a console session's badge colour to one of the palette (see `Session.colour`); persisted, and broadcasts `session_upserted`. A `colour` outside the palette is refused with `unreadable_request`, and a project session with `internal_error` (the coordinator's `bail!`, with the reason as `detail`). A chosen colour counts as held for the next console session's assignment, like an assigned one |
| `send_message` | `session`, `segments` | Writes a message into a running session; `segments` are the message in order (`MessageSegment`, see "The composer queue"): its image segments are images placed in its text, at most ten (see "Slash commands and images" below; more, or a path that is not one saved for the session, is refused with `unreadable_request`, `field`: `segments`), with which its text may be empty, and its file segments are written as their paths where they stand. Refused while the session's own agent is waiting for the user: the message would be discarded and its trailing Enter would answer whatever dialog is up. A session that reads `waiting_user` only because a screen its agent raised is recognised on its terminal (the `agent_dialog` hold in "Messages held until a session can take them" in `docs/product/message-delivery.md`) takes the message into its queue and is answered with success; it is written once the screen is gone. A session that reads `dormant` holds its messages in the same way. A session whose writes are held because its last turn stopped on its account's usage limit (the `usage_limit` hold) is written this message all the same, ahead of the messages held for it, and is answered as written (see `docs/product/messages-held-after-a-usage-limit.md`). A session that reads `waiting_user` only because a `request_session` call of its own is waiting takes a message as usual — that request is answered in its dialog, not at the terminal (see "Waiting for the answer" in `docs/product/session-requests.md`). The console session's own `instruct_session` tool holds such a message instead of refusing it — the user can be told to answer the prompt first, the console session cannot. Refused too, with `session_trust_pending`, while the session's agent is showing, or may still show, its folder-trust confirmation, since the trailing Enter would answer it: for Grok Build from launch until its first hook, and for Claude Code until both its first hook has arrived and its terminal has bracketed paste on at that hook or after it, either of which may be after another startup screen; for Codex, which runs none until its first prompt, until Octoboard's press of the confirmation, a hook, the person's answer in the terminal being seen to replace the confirmation, or its first terminal title with none shown; and for any session running without hooks (a plain launch, a launch whose plan leaves the hooks out, or one whose hooks were found absent), until its input box is drawn with no confirmation shown; the console session's tool, and every other message Octoboard writes, holds it until then instead. Refused with `field_required` (`field`: `segments`) when the message has no image and nothing but whitespace is left of its text once its control characters and the characters Claude Code treats as invisible are removed (see "Messages held until a session can take them" in `docs/product/message-delivery.md`). Answered once the message is written or queued and, for a Claude Code session at its prompt, once the few-second check that its agent sent it has ended; a message left unsent is not refused, but reported to every client as a `message_not_sent` notice. For a Codex session whose private app server takes messages into Codex's own queue, refused with `message_refused` (`agent`, `detail`: Codex's reason) when Codex refuses the message outright, which is then not sent by any route, and with `message_acceptance_unconfirmed` (`agent`) when Codex may have taken it without confirming it, which is then not sent again |
| `save_pasted_image` | `session`, `data?`, `upload?` | Saves an image the user pasted into a running session's terminal as a file on the daemon's host, for the session's agent to read by path: the window pastes the path it is answered with, which an agent whose provider declares `capabilities.message_images` takes as an attached image whether or not the daemon runs on the machine the clipboard is on. `data` is the image as a PNG, JPEG, GIF or WebP file (judged by its signature, which gives the file's extension), base64-encoded, of at most 10 MiB decoded; or, in place of `data`, `upload` names an upload of this connection whose parts hold it (see "Uploading a pasted image in parts"), refused with `upload_unavailable` or `upload_parts_mismatch` and saved as `data` would be; exactly one of the two is given. Anything else, or a write that fails, is an `error` with no code the window knows. The file is written under the session's scratch directory (`~/.octoboard/run/<session>/pasted/`), readable by its owner alone and named `paste-<milliseconds>-<n>.<extension>`, with nothing in the name an agent's path detection splits on, and is removed with the scratch directory when the session's process ends; for an interrupted session it is written into the session's composer directory instead (see "The composer queue"). Answered with `pasted_image_saved`; refused with `unknown_session`, `session_not_running` for an archived session or one starting or ending, or `provider_unsupported` (`operation` `message_images`) for a session of a provider without `capabilities.message_images`, whose agent would read the path as text |
| `send_command` | `session`, `command` | Writes `command`, one line beginning with `/` and its arguments, into a running session for its agent to run as one of its own slash commands, for a provider whose `capabilities.slash_commands` is true (see "Slash commands and images" below). Refused as `send_message` is, with `unreadable_request` (`field`: `command`) for a command that is not one line beginning with `/`, with `command_not_recognised` when the agent's completion offers another command in its place, with `command_not_found` when its list says it has no such command, and with `provider_unsupported` (`slash_commands`) otherwise. Answered with `ack` once written |
| `list_session_skills` | `session` | Lists the skills the session's agent offers, and for an agent whose custom commands act as skills (Claude Code) those commands, as its launch would find them: from the session's own working directory and account directory, with the compatibility sources its launch settings turn on, and the skills of the extension library's packages its rules give the launch, where its agent takes them natively (as its launch names them; none for an agent given them through the skill index). Answered with `session_skills_listed`. An agent whose `capabilities.skill_mention` is null answers an empty list, which is no error. Read from the disk afresh on every request. Refused with `unknown_session`, with `session_skills_timed_out` when the scan did not finish in time (nothing is then listed), and for an account directory the agent's variable cannot name as the session's launch refuses it (an uncoded error, raised only for a layout whose variable names the parent of the directory, which no agent that declares a `skill_mention` has today). See "Session skills" below |
| `create_queued_message` | `session`, `segments`, `command?`, `mode?` | Puts one of the user's messages at the end of the session's composer queue (see "The composer queue"), for any session that is not archived, running or not. `mode` is `now`, `when_idle` or `manual`, and defaults to the session's `send_mode`; `now` hands the message to delivery at once, as `send_queued_message` does. `segments` are the message in order: its images, at most ten, each a path `save_pasted_image` answered for this session, and its files, paths given to the agent, each where the user placed it; `command: true` marks the message as a slash command, sent as `send_command` sends one, whose text is stored as its one segment, normalised: its control characters and the characters Claude Code treats as invisible removed and surrounding whitespace trimmed. Answered with `queued_message_created`; every client is sent `session_message_queue`. Refused with `unknown_session`, `session_archived`, `field_required` (`field: segments`) for a message with no image and no file whose text is blank once its control and invisible characters are removed, or a command with images or files, `unreadable_request` (`field: command`) for a command that is not one line beginning with `/`, (`field: segments`) for an image that is not one of this session's or more than ten, a path named more than once or a file another request moved away first, `provider_unsupported` for images to a provider without `message_images` or a command to one without `slash_commands` or to one that cannot clear its input box before a lone command, and `limit_exceeded` (`queued_messages`, `max` 100). A refused request moves no file |
| `transfer_queued_message` | `session`, `message`, `to` | Moves a queued message to the end of another session's composer queue (see "The composer queue"): a project session's goes only to another session of the same project, and a console session's only to another console session of the same console; `to` is never the session itself or an archived session, running or not. The message becomes a new one in `to`'s queue, with an id of its own, its segments, the mode it had, `waiting`, no `failure` and the time of the transfer, and leaves this session's queue. Answered with `queued_message_created` (`message` the new id); both queues are sent as `session_message_queue`. Refused, with nothing changed, with `unknown_session` (for `session` or `to`), `session_archived` (either), `queued_message_not_found` (also for a message whose segments or command changed while it was copied), `queued_message_sending`, `unreadable_request` (`field: to`) for `to` being `session`, of the other level (project to console or the reverse), or outside its project or console, (`field: segments`) for a file gone meanwhile, and, as `create_queued_message` is for the agent of `to`, `field_required`, `provider_unsupported` and `limit_exceeded` (`queued_messages`, `max` 100) |
| `update_queued_message` | `session`, `message`, `segments?`, `command?` | Changes a waiting queued message: a field left out is left alone, `segments` given replace the message's whole; clears its `failure`. A message the change leaves a command has its text stored normalised, as `create_queued_message` stores it. Answered with `ack`; every client is sent `session_message_queue`. Refused as `create_queued_message` is, and with `queued_message_not_found` and `queued_message_sending` |
| `set_queued_message_mode` | `session`, `message`, `mode` | Sets the mode a queued message waits in, `when_idle` or `manual`, and clears its `failure`. Answered with `ack`; every client is sent `session_message_queue`. Refused with `queued_message_not_found` and `queued_message_sending` |
| `move_queued_message` | `session`, `message`, `position` | Moves a queued message to `position`, counted from 0 among the other messages; past the end puts it last. Answered with `ack`; every client is sent `session_message_queue`. Refused with `queued_message_not_found`; a negative `position` is not read, and refused with `unreadable_request` and a `detail` |
| `send_queued_message` | `session`, `message` | Sends a waiting queued message now, whatever its mode and the session's status, through the session's message delivery and under its holds; a session with no process is resumed as `resume_session` resumes it, and the message handed over once the session can take one. Answered with `ack` once delivery has written or queued the message, or the resume has started; a refusal is answered with its error and set as the message's `failure` (`refused`), the message back in its place with its mode, and so is a resumed session that ends again before it takes the message (`session_not_running`). Refused with `queued_message_not_found` and `queued_message_sending` |
| `withdraw_queued_message` | `session`, `message` | Takes a queued message off the queue: one waiting, one a send now waits to hand over once the session it resumes can take one, or one delivery holds queued and has not written. Deletes the files its own create or update moved into the composer directory, unless it was written already (see "The composer queue"). Answered with `ack`; every client is sent `session_message_queue`. Refused with `queued_message_not_found`, and with `queued_message_sending` for one being handed over or written |
| `set_session_send_mode` | `session`, `mode` | Sets the session's default send mode for new messages, `now`, `when_idle` or `manual` (`Session.send_mode`). Answered with `ack`; broadcasts `session_upserted`. Refused with `unknown_session` |
| `answer_interaction` | `session`, `interaction`, `choice?`, `text?`, `answers?`, `dismiss?` | The user's answer to the prompt published as the session's `interaction`, named by its `id`: `choice` (a choice's `id`) for a `permission` prompt, with `text` for a choice that takes it; `answers`, one `{selected: [u32], text?}` per question in order, for a `question` prompt; or `dismiss: true` to decline dismissible questions. The daemon presses it into the agent's terminal and answers with `ack` once the prompt is seen gone (see "Answering a session's prompts" below). Refused with `interaction_not_waiting`, `interaction_answer_failed`, `field_required` or `unreadable_request` (`field`: the field that does not fit the prompt), `unknown_session`, or `provider_unsupported` (`interactions`) |
| `create_pasted_image_upload` | `session`, `size` | Starts uploading a pasted image of `size` bytes, 1 to 10 MiB, in parts, to a running or interrupted session, for a client whose link cannot carry the image in one frame within the silence limit (see "Uploading a pasted image in parts"). Answered with `pasted_image_upload_created`. Refused with `unknown_session`, `session_not_running` for an archived session or one starting or ending, `provider_unsupported` (as `save_pasted_image` is), a size of nothing or over 10 MiB (an `error` with no code the window knows), and `limit_exceeded` (`image_uploads`: two image uploads under way on this connection; `image_upload_bytes`: the declared sizes of every connection's image uploads would pass 64 MiB) |
| `write_pasted_image_part` | `upload`, `offset`, `data` | Adds the next part of an upload: `data` is base64, at most 1 MiB decoded, and `offset` the bytes received before it. Answered with `ack`. Refused, discarding the upload, with `upload_unavailable`, `upload_parts_mismatch`, `limit_exceeded` (`upload_part_bytes`), or data that is not base64 (an `error` with no code the window knows). Parts are taken in the order their frames arrive, so a client may send the next before the `ack` of the last |
| `delete_pasted_image_upload` | `upload` | Discards an upload. Answered with `ack`, also for an upload this connection no longer holds |
| `create_attachment_upload` | `session`, `name`, `size` | Starts uploading a file of `size` bytes, 1 byte to 100 MiB, called `name` where it came from, to attach it to a running or interrupted session (see "Attaching a file"). Answered with `attachment_upload_created`. Refused with `unknown_session`, `session_not_running` for an archived session or one starting or ending, a size of nothing or over 100 MiB (an `error` with no code the window knows), and `limit_exceeded` (`attachment_uploads`: two attachment uploads under way on this connection; `attachment_upload_bytes`: the declared sizes of every connection's attachment uploads would pass 512 MiB) |
| `write_attachment_part` | `upload`, `offset`, `data` | Adds the next part of an attachment upload, as `write_pasted_image_part` does an image's: `data` is base64, at most 1 MiB decoded, and `offset` the bytes received before it. Answered with `ack`. Refused, discarding the upload, with `upload_unavailable`, `upload_parts_mismatch`, `limit_exceeded` (`upload_part_bytes`), data that is not base64, or a write that fails (an `error` with no code the window knows) |
| `save_attachment` | `session`, `upload` | Saves the file an attachment upload of this connection holds under the session's scratch directory, or its composer directory for an interrupted session, for the session's agent to read by path. Answered with `attachment_saved`. Refused with `unknown_session`, `session_not_running` for an archived session or one starting or ending, `upload_unavailable` (also for another session than the upload's) or `upload_parts_mismatch`; a write that fails is an `error` with no code the window knows. The upload is gone either way |
| `delete_attachment_upload` | `upload` | Discards an attachment upload. Answered with `ack`, also for an upload this connection no longer holds |
| `interrupt_session` | `session` | Stops the turn the session's agent is running, as the user pressing its interrupt key in the terminal would, and replies with `session_interrupted`; no ownership is checked. The process and its conversation stay, and the session goes back to `idle`. The key is the agent's own, written on its own and never joined to a message: one Esc for Claude Code and Codex, Ctrl-U then Ctrl-C for Grok Build (which ignores Esc, and whose Ctrl-C clears text in its composer instead of cancelling the turn). A draft in Grok's composer is cleared first with Ctrl-U, one press at a time until the screen shows the composer empty, and the note says so (Grok may let the user undo it with ctrl+z); a draft that does not clear gets no Ctrl-C. In either clearing (this one, and that of a restored prompt below) each Ctrl-U is waited for up to five seconds to show in the box before the next goes in, and a press not seen in that time, or the clearing's own limit running out (fifteen seconds, or one second for each press it plans if that is more), ends the clearing with no further press, the box then counting as cleared only if the screen shows it empty. The input box is read off the screen with faint text left out, such as Claude Code's placeholder in a fresh session's empty box, or off the screen as drawn for an agent whose provider declares that its input box can only be found by something it draws faint, whose placeholder then counts as an empty box. It is written only while the session reads `working` by its hooks and its terminal title shows the turn running, checked right before each key, so a turn that ends meanwhile gets no key. When the agent puts text back in its input box at the cancel (Claude Code and Grok Build the interrupted prompt, for a key before the model has shown anything; an agent whose provider declares that a cancel gives held messages back, the messages it still held), the daemon watches the box for three seconds after the title shows the turn stopped, or until the turn has ended if that is later (within the five-second wait below; a turn that ends before its title turns waits for the title within it; neither wait goes on once the agent has started a turn of its own), and clears the prompt as soon as it shows, with Ctrl-U, one press at a time while the screen shows text there, as long as the box was empty before the interrupt key and nothing else has been written meanwhile, and no press goes in once the title has left the prompt or a turn of the agent's own has started; text left there is reported in the note. Messages Octoboard has for the session are held from the first key until the reply, so none joins the restored text, and are written afterwards. A cancel the user makes in the terminal is left as the agent leaves it. Once the interrupt key is in, the reply waits up to five seconds for the turn to end, which counts even when a message the agent had queued starts the next turn at once. Clearing a draft before the key, or a restored prompt after it, can make the reply take longer, and a box watched for a restored prompt that stays empty holds the reply until that watch's three seconds have passed. A session not in a turn (at its prompt, with or without background work) is answered with `interrupted: false` and nothing is written; so is a session another `interrupt_session` is already interrupting. Refused, with nothing written: `session_not_running` for a session that is archived or interrupted, has no process, or is still being launched or not yet past its startup screens; `session_trust_pending` while its agent shows its folder-trust confirmation; `session_waiting_for_user` while its agent waits on the user (a permission prompt or question, a screen of its own recognised on the terminal, Codex's `Action Required` title) or a `request_session` call of its own holds its hand up; `session_busy` while it is being switched to another account, handed off, having its branches transferred, given another parent or restarted for a change of its account's sharing. An id that names no session is `unknown_session`. A message Octoboard wrote during the turn that the agent held and gave back, and that this clearing removed, is not lost: it is queued again, held until the next message is written into the session and written right after it, so the agent stays stopped meanwhile; where it cannot be written again, or the box showed only the placeholder of a long paste (which may stand for that message or for the interrupted prompt), every client is told instead (`message_cleared_after_cancel`). The same holds for several such messages the box began with, each queued again in the order written; text typed after them is told as a draft cleared (`draft_discarded`) |
| `rename_session` | `session`, `title` | The title is stored trimmed and cannot be blank (`field_required`) |
| `release_session` | `session` | Makes a project session independent from its parent, whoever it is, and broadcasts `session_upserted`: `bound_to` is cleared and the session is an ordinary independent project coordinator, the user's own. A project coordinator keeps the sessions bound to it, and branches stay with their session. Allowed whether the session is running or not, and refused for a console session, an independent session, and a session, or the parent it is bound to, that is being started, resumed, handed off, switched to another account or having its parent changed. The refusals are `console_session_never_bound`, `session_not_bound`, `session_binding_changed` (the binding moved between the check and the write), `session_changing` and `session_owner_changing`; an id that names no session is `unknown_session`. A running session is told in a message, queued while it cannot take one, that it has no parent and which tools it has; one with no process is told when it next starts, ahead of any instruction of that launch, as the notice every change of parent leaves for a session that was not running (see `release_session` under the MCP tools). The former parent is told in a message, queued while it cannot take one, that the user released the session, so it can no longer instruct, drive or archive it (it can still tell it something with the MCP tool `inform_session`) and should treat any work it handed the session as left with the user; a parent with no process is not told, and a later attempt by it to drive the session is refused as not its own |
| `bind_session` | `session`, `owner` | Binds an independent, unarchived project session to a parent at the user's request and broadcasts `session_upserted`: a running console session of its console, or a running project coordinator of its project other than itself, a project parent only while the session has no sessions of its own, archived ones included. Bound to a console session it stays a coordinator; bound to a project coordinator it becomes a worker and its report panel pages are withdrawn. Refused, with nothing changed, as `console_session_never_bound`, `session_archived`, `session_already_bound`, `owner_cannot_own`, `session_changing` or `session_owner_changing`; an id that names no session is `unknown_session`. It is answered once the binding is written; the session, when running, and then its new parent are told afterwards in messages, queued while one cannot take one; the new parent's message is sent only while the session is still bound to it, looked at right before it is written, queued or kept (after any wait on a claim on the parent too), and is dropped, neither written nor kept, should the session have been released or bound to another parent meanwhile; a session with no process is told when it next starts, ahead of any instruction of that launch, as the notice every change of parent leaves for a session that was not running. A notice that fails does not undo the binding |
| `list_pages` | `session` | A session's report panel pages, oldest first. Answered with `page_list` on the asking socket. `session` is the session that pushed the pages, a console session or a project session; one that names no session is refused with `unknown_session` |
| `list_scheduled_tasks` | — | Every scheduled task, oldest first. Answered with `scheduled_tasks_listed` on the asking socket. See "Scheduled tasks" |
| `create_scheduled_task` | `console_id`, `project_id?`, `launch?`, `prompt`, `schedule`, `enabled?`, `auto_archive?`, `catch_up_hours?`, `script?` | Creates a scheduled task, enabled unless `enabled` is false (absent is true), with automatic archiving off unless `auto_archive` is true, with no catch-up of missed runs unless `catch_up_hours` names a window, and with no script step unless `script` is given, with its next run computed from now (none for a task created disabled), and answers `scheduled_task_saved`; every client is sent `scheduled_task_upserted`. Refused, with nothing stored, as "Scheduled tasks" sets out |
| `update_scheduled_task` | `task`, `console_id?`, `project_id?`, `launch?`, `prompt?`, `schedule?`, `auto_archive?`, `catch_up_hours?`, `script?` | Changes a scheduled task and answers `scheduled_task_saved`; every client is sent `scheduled_task_upserted`. A field left out is left alone; `launch` replaces the task's launch settings whole; `script` is tri-state like `project_id`: absent leaves the script step alone, a value replaces it whole, `null` removes it; `project_id` is tri-state: absent leaves the project alone, `null` makes it a console task, a value makes it a task of that project, checked against the resulting console; `console_id` moves the task to that console, keeping its project only when `project_id` is absent and the project belongs to the new console (else `unknown_project`). The whole result is checked as `create_scheduled_task` checks a new task, except that a one-off time is refused as passed only when `schedule` is given. The edit never changes whether the task is enabled. The next run is left as it is when `schedule` is unchanged (an occurrence already due is neither dropped nor given twice) and computed again from now when it is changed (none while the task is disabled); it is decided from the task as it is when the edit lands. Refused, with nothing changed, with `unknown_scheduled_task` and as "Scheduled tasks" sets out |
| `set_scheduled_task_enabled` | `task`, `enabled` | Turns a scheduled task on or off and answers `scheduled_task_saved`; every client is sent `scheduled_task_upserted`. Turning it off clears `next_run_at`; turning it on computes it from now, and turning on a task that is already on leaves it alone. Refused with `unknown_scheduled_task` |
| `delete_scheduled_task` | `task` | Deletes a scheduled task; answered with `ack`, and every client is sent `scheduled_task_deleted`. Refused with `unknown_scheduled_task` |
| `run_scheduled_task` | `task` | Runs a scheduled task once now, whatever its schedule and whether it is enabled, leaving its schedule alone; answered with `ack` once the task is found, and the run is announced with `scheduled_task_run_added` once its launch has settled. Refused with `unknown_scheduled_task`, and with `daemon_shutting_down` once the daemon has begun to stop. See "Scheduled tasks" |
| `list_scheduled_task_runs` | `task` | The task's kept runs, most recent first. Answered with `scheduled_task_runs_listed` on the asking socket. Refused with `unknown_scheduled_task` |
| `submit_page` | `page`, `data` | A report panel form submission; `data` is an object of the submitted fields: one key per input field and, for the submitter pressed, its `name`, each value a string, a number, a boolean or an array of strings (a multiple choice, in its options' order). Each key must name an input field or submitter of the page, and the values are not checked beyond their shape (the client has checked them; a hidden field is left out); anything else is refused with `unreadable_request`. Written into the session that pushed the page, found from the page itself, as a user message naming the page, one `key: value` line per field in the order sent with an array joined by `, `; held rather than refused while that session is `waiting_user`, since the session is not the one who has to answer that prompt. Refused with `unreadable_request` when the page has no submitter, and so no form; refused when `page` is not its session's newest page — history pages are read-only — and, as an unknown page, when its session has the worker role and so no tool to read the submission (its pages are withdrawn when it becomes one, below). **A page takes one submission**: the daemon marks the page submitted (stored as `Page.submission`) in one step that also checks that it is the newest and not yet submitted, broadcasts `page_submission` with the submission, and only then delivers the message, so that of several submissions racing for a page, from one window or from several, exactly one is delivered and the others are refused with `page_already_submitted`. Each change of the mark raises `Page.submission_revision` in the same store write and is broadcast with the revision the store gave it. A delivery that certainly failed (the session is not running, the daemon is stopping, or the message was refused, as `send_message` is with `message_refused` when a Codex session's own queue refuses it) takes that mark off again — only that one, named by its revision, so a late clearing never takes off a later mark — and broadcasts `page_submission` with a `null` `submission`, and the error is returned, so the form can be submitted again. One whose acceptance is unconfirmed (`message_acceptance_unconfirmed`, when a Codex session's queue did not confirm taking it, or the writing task did not come back) keeps the mark: the message may already be there, and the error is returned |
| `list_extensions` | — | The extension library (see "The extension library"): every package with every version it has stored. Answered with `extension_list` on the asking socket |
| `import_extension` | `path` | Imports a skill or plugin package from `path`, a folder or a zip archive on the daemon's host (absolute, or starting with `~`), as a package of origin `import`. A `plugin.json` (at the package's top, in `.claude-plugin/` or in `.codex-plugin/`) makes a plugin, else a `SKILL.md` at its top makes a skill; where the folder or archive has neither but holds a single folder at its top, that folder is the package. Its name is the manifest's `name` (a skill's from the `SKILL.md` front matter), else the folder's or archive's name; its version the manifest's `version`, else none. The package is copied into the library, checked, then recorded with the default rule (see "The extension library"); a refused import leaves nothing behind. Refused with `path_not_absolute` or `path_not_found`, `extension_not_recognised` for no package, `extension_manifest_invalid` for a manifest that cannot be read or a name or version breaking the rules, `extension_archive_unreadable` for a file that is no readable zip archive, `extension_package_unsafe` for an entry landing outside the package (an absolute path, a `..`, a name with a backslash or starting with a drive such as `C:`, a link leading out, anything but a file, a directory or a link to a file inside the package), `extension_too_large` past 64 MiB or 10,000 entries unpacked, and `extension_name_taken` while the library holds an imported package of the same name, compared without regard to case. Answered with `extension_imported`; every client hears of the library from `extension_list` |
| `list_extension_files` | `extension` | The file tree of the current version of the package `extension` (its id). Answered with `extension_files`; refused with `unknown_extension` |
| `read_extension_file` | `extension`, `path` | One file of the current version of the package `extension`, read only; `path` is below the package's directory, in the wire form of paths. Answered with `extension_file_read`; refused with `unknown_extension`, or `extension_file_not_found` for a path that is no regular file of the package (a link in its way included). There is no request that writes into a package |
| `delete_extension` | `extension` | Deletes the package `extension` as a whole: its record and every stored version. Answered with `ack`; refused with `unknown_extension`, and with `extension_built_in` for a built-in package (origin `built_in`), which is turned off (`set_extension_enabled`) instead to stop it reaching sessions. Every client hears of the library from `extension_list` |
| `list_extension_marketplaces` | — | The plugin marketplaces recorded (see "The extension library"), by name. Answered with `extension_marketplace_list` on the asking socket |
| `add_extension_marketplace` | `source`, `format?` | Records the plugin marketplace at `source`: an absolute folder on the daemon's host (or one starting with `~`), read where it is; a git URL (`https://`, `ssh://`, `file://` or `user@host:path`; `http://` and `git://`, which carry the repository unauthenticated, are refused); or a GitHub repository as `owner/repo`, recorded as its `https://github.com/owner/repo.git` URL. A git repository is cloned (shallow) by the daemon with the user's own `git` into `~/.octoboard/extensions/.marketplaces/<id>/`, without its `.git`. The catalogue is read in `format`, the id of a provider whose agent defines a marketplace format (`ProviderInfo.marketplace_format`; Claude Code's catalogue is `.claude-plugin/marketplace.json`, Codex's `.agents/plugins/marketplace.json`), or, where `format` is absent, in the one the source has, the first in the registry's order where it has several. Refused with `provider_unsupported` (`marketplace_format`) for a provider that defines none, `path_not_absolute`, `path_not_found` for a folder that is not there, `path_not_a_directory` for a file, `directory_unreadable`, `extension_marketplace_not_recognised` for a source that is none of these or has no catalogue of the format, `extension_marketplace_manifest_invalid`, `extension_marketplace_fetch_failed` for a repository that cannot be cloned (or `binary_not_found` with no `git`), and `extension_marketplace_name_taken` while a marketplace of the catalogue's name is recorded (compared without regard to case). Answered with `extension_marketplace_added`; every client hears of the marketplaces from `extension_marketplace_list` |
| `refresh_extension_marketplace` | `marketplace` | Reads the marketplace's catalogue again, a git marketplace cloned afresh (its copy replaced only once the new one reads). Answered with `extension_marketplace_refreshed`; refused with `unknown_extension_marketplace` and as `add_extension_marketplace` is for a catalogue that cannot be read. Every client hears of the marketplaces from `extension_marketplace_list` |
| `remove_extension_marketplace` | `marketplace` | Forgets the marketplace and its copy. The packages installed from it stay in the library with `marketplace` cleared and `auto_update` off: they can no longer be updated. Answered with `ack`; refused with `unknown_extension_marketplace`. Every client hears of the marketplaces from `extension_marketplace_list` and of the library from `extension_list` |
| `list_marketplace_plugins` | `marketplace` | The plugins the marketplace's catalogue offers, as last read (a folder marketplace as it is now), in the catalogue's order. Answered with `marketplace_plugins_listed`; refused with `unknown_extension_marketplace` |
| `install_marketplace_plugin` | `marketplace`, `plugin` | Installs the plugin named `plugin` in the marketplace's catalogue into the library as a package of origin `marketplace`, named as the catalogue names it, with `auto_update` off. The daemon fetches it itself: a path inside the marketplace is copied from it, a GitHub or git source is cloned (at its `ref` or `sha` where the catalogue gives one, the plugin taken from its `path` for `git-subdir`) without its `.git`. Its version is its manifest's `version`, else the first 12 hex digits of the git commit it was fetched at (the marketplace's own for a path inside a git marketplace or a folder that is a git repository), else none. The new package is recorded with the default rule (see "The extension library"). Answered with `extension_installed`; refused with `unknown_extension_marketplace`, `unknown_marketplace_plugin`, `marketplace_plugin_source_unsupported`, `extension_marketplace_fetch_failed`, `extension_name_taken` while the library holds that marketplace's package of the name, and the refusals of `import_extension` for what was fetched. Every client hears of the library from `extension_list` |
| `check_extension_updates` | — | Reads every marketplace again (a failure is logged and leaves that one as last read), then tells which packages of a recorded marketplace it offers another version of: the catalogue's `version`, the plugin's own manifest's for a path inside the marketplace, or, for a git source the catalogue states no version of, the version a fetch would install. Installs nothing. Answered with `extension_updates_checked` |
| `install_extension_update` | `extension` | Installs the version the package's marketplace offers now beside the versions it holds and makes it current: launches from then on are given it, and a running session keeps the version its launch was given. A version still stored is made current again rather than fetched; a package that is up to date is left as it is. There is no choosing or going back to another version. Then removes every version no unarchived session uses (see "The extension library"). Answered with `extension_installed`; refused with `unknown_extension`, `extension_not_updatable` for a package not installed from a recorded marketplace, and as `install_marketplace_plugin` is |
| `set_extension_auto_update` | `extension`, `auto_update` | Turns the package's automatic updates on or off. Answered with `ack`; refused with `unknown_extension`, and with `extension_not_updatable` for turning them on for a package not installed from a recorded marketplace. Every client hears of the library from `extension_list` |
| `set_extension_enabled` | `extension`, `skill?`, `enabled` | Turns the package `extension` on or off, whatever its origin (a built-in package included). A package that is off reaches no session whatever its rules say, and keeps its rules; the change reaches new and restarted sessions only. With `skill`, turns on or off that one skill of a plugin instead, by the name the package's `skills` give it: the name is kept in the package's `disabled_skills` (sorted; kept across the plugin's updates, and a name no skill of the current version bears does nothing), a skill listed there reaches no session while the plugin is on, and the plugin's other skills and its MCP servers are given as before. A plugin whose skills are all off is still given, for its servers and whatever else it holds. Answered with `ack`; refused with `unknown_extension`, which also answers a `skill` the package's current version does not hold and a `skill` of a package that is no plugin (turning a listed name back on is let through). Every client hears of the library from `extension_list` |
| `get_extension_rules` | `extension` | The assignment rules of the package `extension` (see "The extension library"). Answered with `extension_rules`; refused with `unknown_extension` |
| `set_extension_rules` | `extension`, `rules`, `base_revision?` | Replaces the assignment rules of the package `extension` with `rules`, in order, each `ExtensionRule`: `{ console_id?, session_kinds, agents? }`, `console_id` the one console whose sessions it matches (absent for every console), `session_kinds` `console`, `project` or `both`, `agents` the agent ids whose sessions it matches (absent for every agent; an empty list matches none). An empty `rules` leaves the package reaching no session. Reaches new and restarted sessions only. Refused with `unknown_extension`, `unknown_console` for a rule naming a console there is none of, `limit_exceeded` (`limit` `extension_rules`) past `max_rules` (32, as `extension_rules` serves it), and `extension_rules_changed` (`extension`) when `base_revision` is given and the rules are no longer at it, having changed since the client read them (a replacement, or a console deletion taking a rule naming it) (absent replaces them whatever revision they are at); a refused request changes nothing. Answered with `extension_rules`, and every client is sent `extension_rules` |
| `list_memories` | `console?`, `project?` | The index of a memory (see `save_memory` under "MCP tools" for an entry's fields): every entry without its `content`, the most recently updated first; exactly one of `console` and `project` names the memory: a console's, or the project's place's (its `host_id` and stored `path`, shared by every project there, of any console); neither is refused with `field_required` (`field` `console`), both with `unreadable_request`, an unknown one with `unknown_console` or `unknown_project`. Answered with `memory_list` on the asking socket |
| `read_memory` | `console?`, `project?`, `memory` | One entry of a memory, `content` included, by its id (`memory`); the memory is named as for `list_memories`. Answered with `memory_content`; refused with `unknown_memory` when the memory has no entry of that id |
| `save_memory` | `console?`, `project?`, `memory?`, `version?`, `summary`, `content`, `local?` | Creates or updates an entry of a memory, named as for `list_memories`, written by the user (`updated_by` `{ "kind": "user" }`), under the rules of the tool of the same name. Without `memory` and `version` it creates an entry, which the daemon gives an id; with both, it updates the entry whose id is `memory` when `version` is its current one, refused with `memory_changed` when another write saved it since, and with `unknown_memory` when there is no such entry. One of the two without the other is refused with `field_required` naming the missing one (`field` `version` or `memory`). `local` marks a console's entry that holds only on this machine: absent is false for a new entry and keeps the entry's value on an update; it is ignored for a project's place, whose entries are never marked. Checked and written in one step with the sessions' saves; a console deleted meanwhile is refused with `unknown_console`. A rule broken is refused with `invalid_memory_summary`, `memory_content_empty` or `memory_content_too_long`, and a new entry in a memory holding 200 with `memory_full`. Answered with `ack`; every client, the asking one included, hears of the entry saved, with its id, from `memory_saved` |
| `delete_memory` | `console?`, `project?`, `memory` | Deletes one entry of a memory, named as for `list_memories`, by its id; refused with `unknown_memory` when there is none. Answered with `ack`; every client hears of it from `memories_deleted` |
| `delete_memories` | `console?`, `project?` | Deletes every entry of a memory, named as for `list_memories`. Answered with `ack`; every client hears of the entries deleted from `memories_deleted`, unless there were none |
| `list_orphaned_memories` | — | The places whose memory no project, of any console, is at any more: what removing their projects left behind. Answered with `orphaned_memory_list` on the asking socket |
| `delete_orphaned_memory` | `host_id`, `path` | Deletes the memory of one such place; refused with `memory_place_in_use` (param `project`, the project there) while a project is at it. Answered with `ack`; every client hears of the entries deleted from `memories_deleted` and of what is left behind from `orphaned_memory_list` |
| `delete_orphaned_memories` | — | Deletes the memory of every such place at once, in one transaction that looks at each place again, so a place a project was added at meanwhile keeps its memory. Answered with `ack`; every client hears of the entries deleted from one `memories_deleted` per place and of what is left behind from one `orphaned_memory_list` |
| `confirm_trust` | `session`, `remember`, `trust_parent_dir?` | The user's go-ahead to a `trust_prompt`, whichever agent is asking: Octoboard may press that session's own folder-trust confirmation, which it does by typing at the session's terminal after checking that the confirmation is still up — for Claude Code a Down and an Enter, once the cursor is seen to move to "Yes, I trust this folder"; for Codex an Enter, with the cursor seen on "1. Trust and continue" and nothing written into the session since the confirmation was sighted; for Grok Build a `y`, while no hook has run, the process is still there and nothing has been written into the session since the confirmation was sighted. Pressing it is what makes the agent record the trust in its own configuration, so its later launches do not ask; for Grok Build the entry Grok wrote into the session's own copy of its trust store is then carried over, unchanged, into the user's own store, and the press counts only once that is done, or, when no hook comes to carry it (a Grok policy that runs none), once the confirmation is seen to have gone from the screen; a hook that comes later still carries the entry. `remember` also records the project's permission (`Project.trust_consent`) once the confirmation has been pressed, so a later confirmation of any agent in that project is pressed without a prompt, and broadcasts the updated `project_upserted`. `trust_parent_dir` (absent means false) records the project's parent directory as trusted instead, once the confirmation has been pressed, and then `remember` adds nothing. Every project whose directory really lies under that directory (see the `trusted_directories` notes under "Records") is covered by it, for every agent — those already there, those added later by any means, repositories the console session clones or adds into it included — and each agent then applies that project's own configuration once it has recorded its trust. The confirmations already waiting under it are pressed at once. The daemon derives the directory from the session's project (it is the prompt's `trust_dir`); a client never names one. A parent that is the filesystem root, the user's home directory (however it is spelled or linked) or a directory containing it is refused, before anything is pressed, with `error` code `trust_directory_too_broad`; so is a project whose path is not absolute (`trust_path_not_absolute`), so is any case where the home directory cannot be determined to check against (`trust_home_unknown`), and so is a project whose parent cannot be checked within a few seconds, as on a mount that does not answer (`trust_directory_unreachable`); a client keeps its dialog open for each of these four. Refused, with nothing recorded and nothing sent, unless `session` is a running project session that is still waiting at its own agent's confirmation and has not been answered (one that is no longer waiting is answered with `error` code `trust_not_waiting`, which a client shows nothing for); a failure to press once it was accepted (the confirmation is not as expected, or something else typed into the session meanwhile) is an `error` with code `trust_answer_failed`, and a Grok Build press whose entry could not be carried over is one with code `trust_not_carried_over`; either records no permission and is also broadcast as a `session_notice` so that it is seen even if the requesting dialog has closed. Octoboard never writes a trust decision into an agent's configuration itself; the one file it writes is the user's Grok Build trust store, with the entry Grok wrote |
| `remove_trusted_directory` | `path` | Stops trusting a directory (compared after lexical normalisation, so a trailing slash does not matter) and broadcasts `trusted_directories_updated`. Projects' own permissions, sessions already running and the trust each agent has already recorded are untouched. Removing one that is not trusted does nothing. Directories are added only by `confirm_trust` |
| `answer_session_request` | `request_id`, `approve`, `agent?`, `account?`, `model?`, `effort?`, `compatibility?` | The user's answer to a `session_request`. `approve` true does what the request's `action` says. For `start` it starts the session the request describes — a project session in its project, or a console session in its console — as `open_session` would, with no `bound_to`: it has no parent and reports to the user, and the requesting session carries on unchanged, neither bound to it nor owning it. For `reopen` and `resume` it brings back the session `target` as `resume_session` does, without an instruction, and its parent and everything bound to it stay as they are; archived parents are reopened first, topmost down, and a name the request carried for an archived session is then given as `rename_session` does (a name that cannot be given is told to the requester and does not undo the reopen). A target that is already running or starting when the answer arrives is left alone and counts as done, as does one that `resume_session` refuses with `session_already_running`, or with `session_already_starting` for the target's own launch or after which the target is no longer without a process; a `session_already_starting` that is a claim for an account switch, a handoff, a transfer of branches or a binding change on the target, or for an archived parent, while the target is still without a process, is not done: the answer fails with that refusal's own error and the requester is told the approval could not be carried out. A name the request carried that was not given because the target was not archived by then is told as `renamed: false` in the result. For `resume_record` it opens a session as `open_session` does on the record the request names, with no `bound_to`, so that it reports to the user. For `switch` it runs the parent's `switch_session_account` on the session `target` and for `handoff` its `handoff_session`, each with the values the user ended the dialog on: `agent` (a handoff's receiving agent) and `account` (a switch's target account, a handoff's receiving account; an explicit `null` is the agent's default account), and `model` and `effort`, each absent where the request's own value stands, an explicit `null` for the agent's own default and a string to pin it. The other values of `agent`, `account`, `model` and `effort` are ignored for the other actions. A switch records a model or effort that is given as the session's own override, checked as `open_session` checks them against the account the session is switched to, before the relaunch that reads it; the previous overrides are put back when the switch fails. A handoff's account left out stands as the request showed it, for the agent the request named; for another agent it is settled as a `handoff_session` call naming that agent with no `account` would settle it. The call's `model` and `effort` stand for the agent it named only. The result of either tool names what was done: a handoff's carries `account`, `account_name` and, where set, `model` and `effort`, a switch's carries `account`, `account_name` and `model` and `effort` where the session has an override, and the `note` says when the user chose differently from what was asked. Everything the operations refuse is refused at that moment as for the tool without a dialog, and the call returns the tool's result. False refuses it and changes nothing (a client sends false when the dialog is dismissed). Approval is answered with `session_opened` carrying the new session, or for `reopen`, `resume` and `switch` the target as it then stands, and for `handoff` the receiving session; refusal with `ack`. The first answer wins. An answer for a request that has already been answered, or that the daemon does not know, gets `session_request_answered`. An approval for one that was withdrawn or timed out, or whose session's process ended before it could be carried out, gets `session_request_not_waiting`; a refusal for one gets the same code. An approval that fails while launching returns that launch's own error. `compatibility` edits apply only to `switch` and `handoff`: each boolean holds a session value, `null` returns to following, and omitted entries keep the requested values (the target's held values for a switch). For a handoff to another agent, the original request's switches are dropped, like its model and effort, before the user's edits are applied. Other actions ignore these edits. For the scheduled task actions (`create_scheduled_task`, `update_scheduled_task`, `set_scheduled_task_enabled`, `delete_scheduled_task`, `run_scheduled_task`) the dialog has nothing to edit: an approval runs the tool's operation as the call asked for it, with the same function the control request of that name runs, and re-checks everything at that moment (a task or project deleted since the request was made, a one-off time gone by); the call returns the tool's result, and the approval is answered with `ack`, not `session_opened`, since no session is started or moved. The extension library actions (`add_extension_marketplace`, `remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`, `set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules`) are answered the same way: nothing to edit, the tool's operation run as the call asked for it on approval and re-checked then, `ack` for the approval. |
| `update_settings` | `auto_close_idle_shell_terminals?`, `auto_pull_repositories?`, `auto_delete_unresumable_archives?`, `resume_sessions_on_start?`, `auto_approve_session_requests?`, `auto_approve_resume_requests?`, `auto_approve_branch_claims?`, `auto_approve_extension_changes?`, `auto_approve_account_switches?`, `auto_approve_handoffs?`, `auto_approve_scheduled_task_changes?`, `ask_questions_as_choices?`, `keep_sessions_in_own_project?`, `memory_enabled?`, `interface_language?`, `keep_awake?`, `keep_awake_when?`, `auto_select_account?`, `auto_switch_on_usage_limit?`, `auto_start_quota_windows?`, `daemon_update_check?`, `daemon_update_channel?`, `notify_session_waiting?`, `notify_scheduled_task_failed?`, `notify_scheduled_task_condition_not_met?`, `notify_scheduled_task_started?`, `default_clone_dir?`, `git_workflow?`, `agent_tags?`, `base_versions?` | Each settable field absent means "leave it alone". Turning `resume_sessions_on_start` on or off resumes nothing now: it is read once when the daemon starts (see the description of the setting below). Turning `auto_delete_unresumable_archives` on starts no scan; the next scheduled one (at most a day away) deletes again. Turning `auto_approve_session_requests`, `auto_approve_resume_requests`, `auto_approve_account_switches`, `auto_approve_handoffs` or `auto_approve_scheduled_task_changes` on or off changes no request already waiting: the first is read when a `request_session` call is made, the second when a `request_resume_session` call is made, the third when a `switch_session_account` call is made, the fourth when a `handoff_session` call is made, the fifth when a call of one of the scheduled task tools that write is made. `keep_awake_when` is `always` or `working`; any other value is refused when the request is parsed. Turning `keep_awake` on or off or changing `keep_awake_when` takes effect at once: the daemon takes or releases its hold on the host's sleep, and `keep_awake_held_updated` follows when what it holds changed (see the description of the setting below). `daemon_update_channel` is `stable` or `beta`; any other value is refused when the request is parsed. Turning `daemon_update_check` on, or changing `daemon_update_channel`, has a daemon that updates itself check for an update at once (see "Daemon updates" below); turning the check off stops the automatic checks and leaves the one `check_daemon_update` asks for. `notify_session_waiting` (default `true`) says whether a session that starts waiting for the user raises a system notification in the clients (the app icon's badge does not depend on it); `notify_scheduled_task_failed` (default `true`), `notify_scheduled_task_condition_not_met` and `notify_scheduled_task_started` (default `false`) say which outcomes of a scheduled task's run (a failed run, a run whose script ended with its condition not met, a run that started its session) raise a system notification in the clients; a client reads them as each `scheduled_task_run_added` arrives, and none is carried by a configuration export. Turning `ask_questions_as_choices` on or off changes no session already open: it is read when a session is launched (see the description of the setting below). Turning `keep_sessions_in_own_project` on or off reaches the git of a running session at once and the file-edit tools only of sessions launched afterwards (see the description of the setting below). `interface_language` is a language tag the interface offers (`ar`, `de`, `en`, `es`, `fr`, `hi`, `id`, `it`, `ja`, `ko`, `pt`, `ru`, `th`, `tr`, `vi`, `zh-CN`, `zh-TW`); any other tag is refused, leaving the whole request unapplied. Turning `auto_select_account` on or off changes no session already open: it is read when `open_session`, `request_session` or `handoff_session` leaves the account out, and then the session runs on the account of its agent whose weekly quota resets soonest and still has some left, or, when none does, on the account it would have taken while the setting is off. Turning `auto_switch_on_usage_limit` on or off changes no session: it is read at the end of a session's failed turn (see "Switching a session whose turn hit the usage limit" below), and has no bearing on how a new session picks its account or on whether an agent's request for a switch is asked about. `default_clone_dir` follows the path rules of `add_project`'s `path` (absolute or `~/`, stored lexically normalised, a relative one refused), and a blank value goes back to the built-in default; a refused value leaves the whole request unapplied. `git_workflow` is an object of the five git workflow settings (`development`: `in_place`\|`branch`\|`worktree`, `squash_before_delivery`, `rebase_before_delivery`, `delivery`: `ask`\|`merge`\|`pull_request`, `revert_gate`), each optional; `squash_before_delivery`, `rebase_before_delivery` and `delivery` apply only while the effective `development` is not `in_place` (the stored values are kept when it is); `revert_gate` applies whatever `development` is; an item left out is left alone, and an unknown `development` or `delivery` is refused when the request is parsed, as any bad enum value is. Broadcasts `settings_updated` only when something actually changed, as `remove_trusted_directory` does. A change that turns `auto_pull_repositories` on also starts the immediate fast-forward pass described in "Fast-forwarding when the setting is turned on" below, whose statuses follow as `project_git_status` broadcasts; an update that leaves the value as it was starts nothing. Turning it off starts nothing and undoes nothing. Turning `auto_start_quota_windows` on looks over the readings already held at once, as described in "Account quotas" below. `agent_tags` is an object keyed by agent wire name (a provider id, today `claude`, `codex`, `grok`) with a list of strings each, replacing that agent's tags; the tags are normalised as a project's are (each trimmed, the empty ones dropped, a later tag dropped when an earlier one matches it ignoring case, the first spelling kept, the order the user's), an empty list clears the agent's tags, an agent left out is left alone, and an unknown key is refused, leaving the whole request unapplied (see the paragraph on `Settings.agent_tags` below). `base_versions` (an object of path to version, each the version of a field this request changes that the client read) checks the write: see "Checked writes". |
| `refresh_git_status` | `console` | Checks every project of `console` against its remote, a few at a time; answered with `ack` at once, and the statuses follow as `project_git_status` broadcasts, one per project as its own check finishes. A project whose check is already running — this call raced ahead of an earlier one, or another client is watching the same console — is not started again, and nor is one whose last check completed less than a minute ago: several clients can each be polling this console on their own 5-minute interval and phase, and without this floor their sweeps would interleave into several checks per project every 5 minutes instead of one. Either way nothing is broadcast for the project that was skipped — it keeps whatever status it already had. An unknown console is `unknown_console`. See "Daemon behaviour, per project" below for what one project's check does |
| `open_project_path` | `project`, `path`, `worktree?` | Opens an existing project-relative wire path with its default application on the daemon's host; a directory opens in the file manager. `worktree` selects the same scoped live root as browsing; absent means the project's own directory. The path and its symlink target must remain inside that scope. Answers `ack` when the host accepts the request (Linux starts `xdg-open` detached, so later launcher failures cannot be observed; Windows asks the shell through `ShellExecuteW` and takes its refusal, such as a file that is not found or a read that is denied, as the launch failure; a call still unanswered after 3 seconds is the shell showing a window of its own and counts as accepted, as does a type with no associated application, for which the shell shows its "Open with" chooser). Invalid, missing and outside-scope paths use the browse errors; what the system could launch rather than show (the rules of `probe_path_links`, an executable bit and an extensionless executable included) is refused with `path_link_refused` and the `cause` `launchable`; launch failures are `path_open_failed` |
| `reveal_project_path` | `project`, `path`, `worktree?` | Shows an existing path in the file manager on the daemon's host: a file is selected in its containing folder, a directory is opened. Scope and path validation match `open_project_path`; a symlink is always selected by its own name, whatever it points at. macOS uses `open -R` to select and `open -a Finder` to open a directory, except that a directory macOS types as a package (`Foo.app`, `Foo.xcodeproj`, which opening would launch) is selected in its parent, as is one whose type cannot be read; Linux requires `gdbus` and a file manager implementing `org.freedesktop.FileManager1`, calling `ShowItems` to select and `ShowFolders` to open a directory; Windows runs `explorer.exe /select,<path>` to select and `explorer.exe <directory>` to open a directory, started detached, since its exit status says nothing of whether it worked. Answers `ack` after the launcher succeeds (on Windows, once `explorer.exe` has started); launch failures are `directory_unavailable` |
| `probe_path_links` | `project?`, `paths` | Asks, for each path the session's terminal showed, what it names on the daemon's host. Answered with `path_links`, one entry per path in order, `none` for anything not reachable. A path is absolute, starts with `~` and a separator the host's paths take (`~/`, and `~\` on Windows; the daemon's home), or is relative. It is reachable when it exists, anywhere on the host, and is judged by where it resolves to once symbolic links are resolved: inside a project root (the project's directory or its place in a worktree of the same repository, even one kept under a temp root), inside a temp root (`/tmp`, `/private/tmp` and the daemon's own temp directory, `$TMPDIR`; on Windows the daemon's temp directory, `%TEMP%`, alone; one that is a filesystem root or holds the home directory is not used), or elsewhere, where only the rules below apply. A relative path is tried against each project root, however it leads out of it (`../sibling/a.ts` is fine when it exists), and is reachable only when exactly one has it; one found in several is `none`, and with no root to try from (`project` absent, or a project whose directory cannot be resolved) it is `none`. A network or device path, as written, is `none` without the disk being touched, since looking at it makes the host connect out: on Windows a UNC path (`\\server\share`, also written with slashes) or a device namespace (`\\.\`, `\\?\` but for a plain drive such as `\\?\C:\`), on Unix the `/net` automount tree, and on macOS also `/home`, `/System/Volumes/Data/home` and `/Network/Servers`, each with everything below it and in any letter case. A spelling inside one of the project's own roots is looked at as it is, even on a share the project is kept on. A symbolic link that leads into such a place is refused the same way, whatever folder the link lies in: the links on the way are followed one by one, without looking at that place, before the path is resolved (at most 64 links; a longer chain or a loop is left to the host's own loop error). On Windows a link that leads to a local volume by its GUID (`\\?\Volume{…}`, what a folder a volume is mounted in leads to) is not followed, and the folder is judged as written. A folder above one of the project's own roots is passed through, but a link that ends there is refused. The project's roots are found within five seconds (when they are not, every path is `none`), and the paths within two seconds more, all together, grouped by the place they lie on: the project root the path is spelled in (a relative path is the place of the root it is joined to, the first one), else the home directory with one more folder (`/Users/me/nas`), else the root of the path as written with its first two folders (`/Volumes/Backup/…`). The places are looked at four at a time, one thread each, so a stalled mount holds one thread and every other place is still answered, as long as fewer places stall than the four threads; when as many stall as there are threads, the places not yet started when the time is up are `none` too. The paths of a place not answered when the time is up, and those of a place whose earlier look is still stuck (until it ends), are `none`: also those of that place that were not yet looked at, and a path may be `none` for that reason alone. A probe thus takes at most about seven seconds. No file is ever opened on the host by a link click, wherever it lies: the client reads it with `read_path_link` (or, for a file of a project root, `read_project_file` at the `view`) and shows it in the file viewer; `open_path_link` is the user's own choice of the default application. What the system would launch rather than show is never opened by it: a file with an executable bit, a path with a component of a bundle-like extension (`.app` and other bundles, `.command`, shell scripts, `.pkg`, `.url`/`.webloc`-style shortcuts and the like), or a regular file whose own name has an interpreter or installer extension (`.py`, `.pl`, `.rb`, `.php`, `.ps1`, `.exe`, `.msi`, `.bat`, `.cmd`, `.com`, `.jnlp`, `.hta`, `.reg`, `.AppImage`, `.run`, `.bin`, `.deb`, `.rpm`, `.flatpak`, `.snap` and the like) or, on Windows, one of the types the shell launches or acts on when opened (a `.lnk` shortcut, `.appref-ms`, `.application`, `.settingcontent-ms`, `.library-ms`, `.search-ms`, `.scf`, `.appx`, `.msix`, `.appinstaller`, `.chm`, `.wsc`, `.sct`, `.inf`, `.diagcab`, and the disk images `.iso`, `.img`, `.vhd`, `.vhdx`), all compared without case; a folder of that kind is not reachable, wherever it lies, while a file is, with `viewer_only` true (`open_path_link` refuses it). Inside a temp root the path and every directory from the root down to it must also belong to the daemon's user and not be writable by group or others; a file of a project kept there is exempt where it is only shown (a click, `read_path_link`, `reveal_path_link`) but not where `open_path_link` would hand it to the host, and a folder of it is not exempt, however its path is spelled. At most 64 paths, else `limit_exceeded` (`limit` `probed_paths`); an unknown project is `unknown_project`. The project's roots, which cost a `git` call, are looked up at most once per probe and reused for a few seconds; at most four probes run at once. A file inside the project or one of its worktrees (not a temp root) also carries a `view`, where to read it with `read_project_file`: the innermost root holding it (a worktree kept below the project's directory is its own), `worktree` (absent for the project's own directory) and its wire `path` there. No file is read to answer: whether the viewer can show the file (text or an image, within the read cap) is for the client to find out by reading it. A project directory carries a `view` naming its entry file: a regular file directly in it named `README` or `README.*`, else `index.<ext>`, ignoring case, `.md` first, then `.markdown`, then other names alphabetically (links are not followed); only the directory's listing is read, never a file. Files and folders outside the project roots, and project folders with no entry file, have no `view`; a file outside the project roots is read with `read_path_link` |
| `open_path_link` | `project?`, `path` | Opens a path `probe_path_links` found reachable, resolving it again by the same rules (with the project's roots looked up afresh): a file with its default application (the user's own choice, never made by a click), a folder in the file manager. A file in a project kept under a temp root must also pass the temp root's rule that others cannot change it. Answers `ack` when the host accepts the request; a path where nothing is any more (deleted, moved or renamed since it was probed) is refused with `file_not_found`, a read the system denied with `permission_denied`, a look that the host did not answer in time, or a place whose earlier look is still stuck (the roots are waited for five seconds, the path two more, as `probe_path_links` waits), with `path_link_refused` and the cause `unanswered`, any other path that is not reachable, one that is `viewer_only` (`launchable`), a file of a project kept under a temp root that others could change (`not_private`), or on macOS a folder the system calls a package (an `.xcodeproj` and the like), with `path_link_refused` and the `cause`, a launch failure with `path_open_failed`, an unknown project with `unknown_project` |
| `reveal_path_link` | `project?`, `path` | Shows a path `probe_path_links` found reachable in the file manager, resolving it again as `open_path_link` does: a file is selected in its folder, a folder is opened, a symbolic link at the end of the path is selected by its own name in its folder, not followed (a link to a folder is selected, not opened), though the path is checked by where it leads. The link is selected only when it lies inside a project root, for a path in a project; inside the temp root that holds the path, for one in a temp root, and then only when its folder and it are the daemon user's and its folder is closed to others (a file link in a project is not checked); anywhere else on the host it is always selected. A root, any other link, and a path ending in `/`, `/.` or `..` are shown as what they resolve to; and on macOS a package folder is selected in its parent. Nothing is launched, so a file that is `viewer_only` is shown too. Answers `ack` when the host accepts the request; refusals and `file_not_found` are those of `open_path_link`, bar its `viewer_only` and package refusals; what resolving the path itself refuses still comes back as `path_link_refused` (`launchable` for a launchable folder), a launch failure is `directory_unavailable` |
| `create_shell_terminal` | `project`, `worktree?`, `path?`, `cols?`, `rows?` | Starts a shell terminal for the project: in the project's directory, or, with `worktree`, in the project's place in that worktree of its repository — the same scoped root `open_project_path` and browsing resolve, so a worktree that is not one of the project's repository's is refused with `worktree_unavailable` and a scope missing there with `source_unavailable`. A non-empty `path`, a wire path as for `open_project_path`, starts the shell in that folder below the root instead (the record's `cwd` is the resolved folder); it is validated like `open_project_path`'s, and one that resolves to something other than a folder is refused with `path_not_a_directory`. `cols` and `rows`, given together, are the grid the client will show the terminal at: the shell starts at that size instead of the default 120 by 32, so a prompt drawn before the client's first `resize` fits its screen; whole numbers out of the range `resize` accepts, or only one of the two, are ignored (anything that is not a whole number from 0 to 65535 refuses the request, as for `resize`). Answered with `shell_terminal_created`, after `shell_terminal_upserted` has been broadcast. See "Shell terminals" below |
| `rename_shell_terminal` | `shell_terminal`, `title` | Names the terminal; the shell's own titles no longer change it. The title is stored trimmed and cannot be blank (`field_required`). Broadcasts `shell_terminal_upserted` |
| `close_shell_terminal` | `shell_terminal`, `only_if_idle?` | Ends the terminal's shell if it still runs (see "Shell terminals" below) and removes the terminal, broadcasting `shell_terminal_deleted`; answered with `ack` once the shell is gone. An exited terminal is removed the same way. With `only_if_idle: true` (default `false`), the daemon checks the process now instead of using the cached `busy` flag; a busy or already absent terminal is acknowledged without closing anything |
| `open_project_terminal` | `project` | Opens the system terminal at the project's directory, on the daemon's host. On macOS that is Terminal.app (`open -a Terminal`), which starts a shell in the directory. On Linux there is no single system terminal, so the first installed program in a fixed list that can be given the directory is used (a program that only inherits its working directory is used when none of those is installed). On Windows it is Windows Terminal (`wt.exe -d .`) when it is installed, else a new console window of `cmd` (`cmd /c start "" cmd /k`); either is started in the directory, which never appears on its command line, where Windows Terminal would split it at a `;` and `cmd` would read `&`, `|` and the like in it. Answered with `ack` once the terminal has been asked to open, not when its window closes. Refused with `terminal_unavailable` when the directory does not exist, the daemon runs on an operating system other than macOS, Linux and Windows, no Linux emulator is installed, the login-shell environment it is looked up in (on Linux and Windows) is unavailable, or the launch fails. An unknown project is `unknown_project` |
| `open_session_in_app` | `session`, `keep_process_ids?` | Opens the session's conversation in its agent's own desktop application on the daemon's host: Claude Code's by running `claude --desktop --resume <conversation>` as the session's account (its configuration directory in the environment) in the session's directory, Codex's (the ChatGPT application) by opening `codex://threads/<conversation>` with the system opener (`/usr/bin/open` on macOS, the shell's own open on Windows); the Claude CLI's run leaves what it started alone when it exits, so the application outlives it. The session's pending recoveries are cancelled by the archive as its process leaves; those of a session with no process, or archived already, are cancelled just before the application is asked. An archived session is opened as it is. Any other session is archived first, as `archive_session` archives it from a user (so nothing resumes the conversation the application holds, which an interrupted session would be, by a selection or by "Resume sessions on start"): the sessions bound to it are archived with it, running ones included, and the open waits until its own process is gone; no branch or worktree is removed. A session with a process must be at rest (waiting for instructions, or stopped on its account's usage limit). `keep_process_ids` (absent means none; ignored for an archived session) are the ids of process trees (see "Process trees") the user chose to keep running, kept before the archive ends the process as `archive_session` keeps them; the rest of what the process started is stopped as it ends and not carried over. The session stays archived when its process does not end in time or the application then fails to open. Refused, with nothing archived or ended: `session_working` while the session is at work (still starting, in the middle of a turn, waiting for the user other than at a usage-limit dialog, showing its background agents or running work in the background), `session_locked` for the session or one bound to it, `session_already_starting` while a launch or another operation holds it, `account_sharing_in_progress` while a change of its account's sharing moves the account's directory, `daemon_shutting_down`, `shell_environment_timeout` when the shell environment cannot be captured, `provider_unsupported` (`operation` `native_app`) for an agent whose provider declares no such application (only Claude Code and Codex have one), `native_app_unavailable` as below for everything else that does not depend on the archive, and `process_shares_agent_console` or `process_in_agent_command_group` for a tree in `keep_process_ids` that cannot be kept. A `session_working` found only by the check repeated after the chosen trees were kept leaves them kept, and the session running. Refused after the archive, with the application not asked: `session_did_not_stop`. Answered with `ack` once the application has accepted the open. Refused with `native_app_unavailable` for an application that is not installed, a session with no conversation yet, a conversation id the agent would not take, and a launch that fails. Where the default account's directory (the only one either application reads) does not hold the conversation's latest record (the record found there as current is missing, or the session's own account directory holds a different copy that is longer or newer), which `probe_native_apps` tells, the conversation is opened all the same: the application may not show it. An unknown session is `unknown_session` |
| `probe_native_apps` | `sessions?` | Asks which agents' desktop applications are installed on the daemon's host: the host is asked whether an application handles the agent's URL scheme (`claude`, `codex`; Launch Services on macOS, the shell's protocol association lookup on Windows, which also finds packaged apps, none on other hosts). For the `sessions` named (at most 200 are judged; an unknown one or one of an agent with no application is left out) it also says which ones' conversations the applications can see (`sessions_seen`) and which not (`sessions_unseen`: the default account's directory does not hold the conversation's latest record, so the application may not show it, though it is still opened); an asked session in neither list was not judged (and none is when the shell environment could not be captured). The judgement walks each record directory once per request. Answered with `native_apps` |
| `open_project_directory` | `project` | Opens the project's directory in the system file manager on the daemon's host: `/usr/bin/open -- <directory>` on macOS, `xdg-open <directory>` on Linux (looked up in the user's login-shell `PATH`), or the shell's own open of the directory (`ShellExecuteW`) on Windows. On macOS, answered with `ack` once `open` exits successfully, bounded to 15 seconds. On Linux, `xdg-open` is detached into its own session and reaped in the background because it may run for the file manager's lifetime; `ack` means the process was spawned, and later launcher failures are not observed. On Windows, answered with `ack` once the shell has accepted the request. None waits for the file manager window to close, and quitting the daemon does not close it. Refused with `directory_unavailable` when the path is not an existing absolute directory, the daemon runs on an operating system other than these three, the Linux login-shell environment or `xdg-open` is unavailable, the process cannot be spawned, on macOS `open` fails or times out, or on Windows the shell refuses the request. An unknown project is `unknown_project` |
| `push_project_branch` | `project` | Pushes the project's current branch and only that branch, never with `--force` and never as a bare `git push` (which would follow `push.default`). A branch that has an upstream is pushed to that remote branch. A branch with no upstream is pushed to `origin` when the repository has one, otherwise to its only remote, and that push records the upstream; several remotes and no `origin` is `no_push_remote`, and nothing is pushed. The local branch header is re-read first (no fetch) and broadcast, so the push is shown against the current ahead count even for a commit nothing had noticed yet; then it publishes `pushing` activity during the request, retaining that branch, counts and error. It takes precedence over overlapping checks and pulls until the push ends; success and failure both restore the latest underlying activity. A project takes one push at a time: a request made while one is in flight is refused with `push_in_progress`, because a second `git push` would run the repository's `pre-push` hook again alongside the first. Answered with `ack` once `git push` has exited. A success is followed by `project_git_status` from a local re-read of the branch header, with no fetch, so the badge's ahead count can drop. Also refused, with nothing pushed: `not_a_git_repository`, `not_on_a_branch` (a detached `HEAD`), `no_commits_to_push` (a branch with no commit yet), `upstream_not_a_remote` (the upstream does not name a remote of this repository), `git_push_failed` (`git`'s own message, or a branch name that cannot be placed in a refspec), `binary_not_found` (no `git`; see "Git environment"). An unknown project is `unknown_project` |
| `switch_project_branch` | `project`, `branch` | Switches the project's own worktree to an existing local branch; `branch` is its canonical wire name below `refs/heads/`, as listed by `list_project_branches`. Requires `.git` in the project directory itself. Validates the literal local reference before `git switch --no-guess -- <branch>`; never creates a branch, guesses a remote branch, forces, stashes, fetches, pushes or fast-forwards (in a partial clone, Git may still fetch missing objects lazily, over the user's own ssh). Answered with `ack` after Git exits. Success publishes a local `project_git_status` re-read to every client. Failure is `unknown_project`, `not_a_git_repository`, `binary_not_found` (no `git`; see "Git environment"), or `git_switch_failed` with `detail` (Git's own message when it ran). Local changes that prevent switching, a branch checked out in another worktree, a deleted branch or invalid wire/reference name are errors. Uses the filtered, non-interactive Git environment below and a two-minute bound per call. Concurrent Git operations are not serialized with it |
| `restore_project_changes` | `project` | After confirmation in the client, restores staged and unstaged tracked changes in the project's own worktree to `HEAD`, including deleting staged additions absent from `HEAD`. Preserves untracked and ignored files, submodule worktrees and gitlinks, commits, the branch and other worktrees. Requires `.git` in the project directory itself, like the branch badge; repository subdirectory projects are refused. Answered with `ack` after Git exits; success publishes a local `project_git_status` re-read without fetching. Refused with `unknown_project`, `not_a_git_repository`, `restore_not_on_branch` (detached HEAD), `no_commits_to_restore` (unborn branch), `git_operation_in_progress` (merge, rebase, cherry-pick, revert or bisect), `binary_not_found` (no `git`; see "Git environment"), or `git_restore_failed` (`detail`). Each Git call is limited to two minutes and 16 MiB stdout / 64 KiB stderr; an inspection that exceeds a bound fails before restoration. A path occupied on disk after removal from the index, a directory where a tracked file belongs, or a symbolic link or file blocking a tracked ancestor is refused before restoration so untracked or ignored content is preserved. Uses the filtered Git environment below. Confirmation is a client responsibility; the request carries the confirmed destructive intent. Git can restore some paths before a later path fails; an error does not promise rollback. Concurrent Git operations, including those from running agents, are not serialized with this request |
| `pull_project_branch` | `project`, `merge?` | Pulls the project's current branch right now: the same check `refresh_git_status` runs per project (see "Daemon behaviour, per project" below), except that the one-minute floor does not apply and the pull happens whether or not `auto_pull_repositories` is on. Unlike the automatic pull, which is fast-forward only and silent about a branch it skips, this one answers with what it did or why it could not. Without `merge` (absent is false): the check runs, and its fetch must succeed, since a fetch that fails pulls nothing (the failure is also recorded as `error` on the status, as for any check). Then a detached `HEAD`, a branch with no upstream and a branch whose upstream branch no longer exists (deleted and pruned, or never fetched) are refused, in that order and before a failed fetch is, as are a branch header that could not be read (`git_pull_failed`); a branch with no commit yet is fast-forwarded to its upstream if `git` allows it, and refused with `git_pull_failed` if not; one with `behind == 0` is `up_to_date`, whether or not it is ahead; one with `ahead == 0` and `behind > 0` is fast-forwarded (`git merge --ff-only @{upstream}`, `fast_forwarded`); one with both `ahead > 0` and `behind > 0` has diverged and is left as it is, answered `needs_merge` with the counts after the fetch, for a client to ask the person to confirm a merge commit. With `merge: true`, which a client sends after that confirmation: no fetch is made (the person confirmed the counts of one just made); the branch header is read again and the same rules apply, except that a diverged branch has its upstream merged in (never `git pull`, so `pull.rebase` and `pull.ff` have no say) as `git merge --no-edit --no-ff --no-squash --commit --no-log -m <message> <oid>`, the oid being what the upstream resolves to when the merge starts and the message what `git fmt-merge-msg` words for merging that branch into the current one (`Merge remote-tracking branch 'origin/feature' into topic`, without the `into` where `git` leaves it out, as on `main` or `master`; `Merge branch 'main' into topic` for an upstream on this repository), so that `merge.ff=only` or a `branch.<name>.mergeOptions` of `--squash` or `--no-commit` cannot turn the merge the person confirmed into a refusal, a squash or an uncommitted merge, and `merge.log` gives the message one shortlog, not two. The message is what a plain `git merge --no-edit` writes, `git` keeping its own cleanup of the message (`commit.cleanup`, a `prepare-commit-msg` hook's lines), except that a `--log` in `mergeOptions` alone adds no shortlog; the comment lines crediting authors (`# By`, `# Via`), which `git fmt-merge-msg` prints and a merge writes only when it opens an editor, are left out. Answered `merged`. A merge with conflicts is aborted with `git merge --abort`, so the working tree is as it was before the request, and refused with `pull_merge_conflict`; a merge is only ever aborted when its `MERGE_HEAD` is that oid, so one someone else started is never touched. A merge already in progress in the project, or whose state cannot be read, is refused with `git_pull_failed` and not touched. A merge request waits, for up to ten minutes, for a check of the same project that is running or waiting for a place to end, as it takes the project's claim; a request that arrives meanwhile gets its check afterwards. `git` runs as a fetch does (see "Git environment"), since a partial clone may fetch objects. Answered with `project_branch_pulled` once done; the statuses follow as `project_git_status` broadcasts (`pulling` while the fast-forward or merge runs, then a status from a local re-read, with no fetch for `merge`). A refusal is not recorded as the status's `error`; the refused request is the report, as for `push_project_branch`. A project whose check is already running gets one more check, with the pull, as soon as that one ends, so the answer always comes from a fetch that started after the request; any number of requests meanwhile share that one rerun and its answer. A project whose check is only waiting for a place in a sweep, or in the fast-forward pass started by turning `auto_pull_repositories` on (at most four projects are checked at once, across every client) does not wait behind it: that check runs at once with the pull, in its place, so the request costs one fetch and no rerun. The in-flight `checking` status is broadcast at once for the request, without the 400 ms delay a sweep's check has. The rerun is skipped too if the project has been removed meanwhile. A request whose check had not ended in ten minutes, or was abandoned (its project removed, a panic), is refused with `git_pull_failed`. Refused, with nothing pulled: `not_a_git_repository`, `not_on_a_branch`, `no_upstream_to_pull`, `pull_merge_conflict`, `git_pull_failed` (the fetch or a local read failed, `git` refused the fast-forward or the merge for another reason, or the wait ended; `git`'s own message as `detail`), `binary_not_found` (no `git`; see "Git environment"). An unknown project is `unknown_project` |
| `refresh_project_git_status` | `project` | Checks one project against its remote right now, the same work `refresh_git_status` does per project (see "Daemon behaviour, per project" below), except that the one-minute floor does not apply, a `git` the cached snapshot does not find is looked for once more (see "Git environment"), and it never fast-forwards, whether or not `auto_pull_repositories` is on. What a client asks when a person wants a status checked again and no more, such as after installing Git. Answered with `project_git_rechecked` once the check that answers it has ended; its statuses are broadcast as `project_git_status` meanwhile, as for any check, the in-flight `checking` one at once, without the 400 ms delay a sweep's check has. It does not wait for a place in a sweep. A project whose check is already running gets this check once that one ends, even when that one also looks for a missing `git` again (it may have looked before the person installed one), and that later check answers, never the one already running; a project waiting for a place in a sweep, or in the pass turning `auto_pull_repositories` on starts, has that check start at once in its stead and look for a missing `git` again, fast-forwarding only as the sweep or the pass would have, and that check answers. However many such requests, and `pull_project_branch` requests, arrive while one check runs, one more check follows it, with the pull if a `pull_project_branch` was among them, and answers the re-checks with its status and the pulls with what its pull did; a `pull_project_branch` that arrives while this check runs gets its own check with the pull once it ends, as for any check. A project that is not a git repository is reported as such (`repository: false`). An unknown project is `unknown_project` |
| `create_account` | `agent`, `name`, `config_dir` | Both fields are required: an account always has a name and a directory. `name` is trimmed and must be non-empty and unique within `agent` (compared trimmed, case-insensitively, including against the default account's own name); a collision is `account_name_taken`, naming the account it collides with. `config_dir` must be absolute or start with `~/`, and is stored lexically normalised; existence is not checked. The normalised directory must not equal another account's of the same `agent`, nor the default account's directory (as the daemon resolved it; until that is determined, the provider's `default_config_dir` under the home directory, such as `~/.claude`); compared lexically without following symlinks, folding case on macOS (a case-insensitive file system) and byte-exact elsewhere, the stored text staying as typed, and a collision is `config_dir_taken`, naming the account using it. Broadcasts `settings_updated` |
| `update_account` | `account`, `name?`, `config_dir?`, `base_versions?` | Renames the account, repoints it, or both, independently; either field absent leaves it alone. Validated as in `create_account`. Broadcasts `settings_updated` when something actually changed. Pointing a sharing account (or one whose last change of sharing is incomplete) at another directory turns its sharing off first, in the directory it was carried out on, with the same refusals as `delete_account`; the account then does not share. A repoint refused after the wait (by the version check) may already have turned the account's sharing off. `base_versions` (an object of path to version, each the version of a field this request changes that the client read) checks the write: see "Checked writes". |
| `add_agent` | `agent` | Puts the agent at the end of `Settings.added_agents`. An undecided list is filled first, once availability is determined (announced by `settings_updated`), so a refusal can follow a change. Refused: `agent_not_installed` when the agent has been determined unavailable, `agent_availability_pending` while availability is not determined yet (the list is not decided until it is, so it cannot be edited before), `agent_already_added`. Broadcasts `settings_updated` |
| `remove_agent` | `agent` | Takes the agent off `Settings.added_agents`; an undecided list is filled first, as for `add_agent`, and is refused with `added_agents_undecided` while it stays undecided. Its accounts stay in `Settings.accounts` untouched, and the consoles, projects and sessions that use it are left as they are. Answered with `ack` and no `settings_updated` of its own when the agent is not on the list; otherwise broadcasts `settings_updated` |
| `reorder_agents` | `agents` | Puts `Settings.added_agents` in the given order, which carries the whole list: it must name exactly the agents on it, each once (a permutation of the current list). An undecided list is filled first, as for `add_agent`. Refused: `agent_order_invalid` when an agent is missing, repeated or not added, `added_agents_undecided` while the list stays undecided. A request that leaves the order as it is is answered with `ack` and no `settings_updated` of its own; otherwise broadcasts `settings_updated`. The order is the one every client lists agents in |
| `reorder_accounts` | `agent`, `accounts: (string|null)[]` | Sets `Settings.account_order[agent]`, the order clients list the agent's accounts in. The list must name every owned account of the agent and its default (`null`), each exactly once; missing, repeated, unknown or other-agent accounts are refused with `account_order_invalid`. A changed order broadcasts `settings_updated`; an unchanged order answers with `ack` only. Automatic account selection takes the accounts in this order (see `Settings.account_order`) |
| `set_default_account_name` | `agent`, `name` | Names the agent's default account (`Settings.default_account_names`). `name` is trimmed; a blank name, or `Default` in any letter case, clears it, back to the client's own word for the default. Refused with `account_name_taken` when another account of the `agent` has the name (trimmed, case-insensitive); the same check refuses `create_account` and `update_account` a name the default account has been given. The word the daemon reserves for the default (`Default`) stays refused to accounts either way. Broadcasts `settings_updated` only when the stored name changed. The directory of the default account is not editable |
| `set_account_disabled` | `agent`, `account` (id or `null`), `disabled` | Turns an account off for new work, or back on; a null `account` names the agent's default account (`Settings.disabled_default_accounts`, by wire name), a stored one is `Account.disabled`. A disabled account is skipped by automatic account selection and refused by `open_session`, the handoff and `switch_session_account` as `account_disabled`; sessions already on it are untouched, and nothing turns it back on but this request. No usage window is started automatically on a disabled account (see `auto_start_quota_windows`); no quota is read for it either, unless a session is running on it (see "Account quotas" below), so turning it off drops its held reading when none is, which may broadcast `account_quotas_updated`, and turning it back on reads it at once with its failure backoff reset, which, with that setting on, also starts the window the reading shows unstarted. Refused with `unknown_account` for an id that is no account of the `agent`. Broadcasts `settings_updated` only when the flag changed |
| `set_provider_setting` | `agent`, `setting`, `value` (`true`/`false` for a switch, the choice's text for a choice setting, or `null`) | Sets the user's choice for one setting a provider declares (`ProviderInfo.settings`), whichever of the provider's accounts a session uses, the default account included. A null value clears the choice: a switch goes back to its default, a choice setting leaves the setting to the agent's native launch and resume behavior; Codex resumes retain saved permissions. A `setting` the provider does not declare, a value of the other kind, or a choice the setting does not offer is refused with `unreadable_request`. Answered with `ack`; broadcasts `settings_updated` only when the stored choice changed. Takes effect on the next launch or resume; running sessions keep what they started with. The daemon does not itself ask for the confirmation a choice declares (`SettingChoice.confirm`, such as Claude Code's `bypass` or Codex's `full_access`); the client does (see "Approval modes" in `docs/product/per-agent-settings.md`) |
| `set_account_sharing` | `account` (id or `null`), `share` | Sets whether the account shares the agent's default configuration (`Account.share_default_config`; see "Sharing the default configuration" below) and carries the change out at once, answering `ack` when it has ended. A null account names the default account, which is refused with `default_account_not_shareable`, as is turning sharing on for an account whose directory resolves to the default account's; an unknown account is `unknown_account`. Refused, with nothing recorded or stopped: `account_in_use` while sessions of the account work under its directory (see `account_sharing`'s `in_use`), or one of its idle sessions turned working before the change ended it, or it is being signed in (its login, or a sign-in to or sign-out of one of its MCP servers is running), and `account_sharing_in_progress` while a change of it runs. Otherwise the account is locked, its idle sessions' processes are ended (what they started is carried over to the resumed process, as for `switch_session_account`; see "Process trees"), the choice is recorded with `Account.share_default_config_incomplete` set and `settings_updated` broadcast, the change runs, and those sessions are resumed on their conversations, whatever its outcome, before the account is let go; `account_sharing` tells the progress throughout (see "Sharing the default configuration" below). Once the daemon has been asked to stop, a change not yet recorded is refused with `daemon_shutting_down`, nothing recorded, the sessions it ended resumed as after any outcome; the daemon's stop waits for one already recorded to finish on the account's directory before the daemon exits. A change that fails part-way is answered with `account_sharing_failed`; nothing is rolled back and the account stays incomplete. Asking again for the value recorded retries an incomplete change and does nothing otherwise. Broadcasts `settings_updated` again when the change completes |
| `delete_account` | `account`, `trash_directory?` | Clears the reference of every console and project that refers to this account — putting each console back on its agent's default account and each project back to inheriting its console's, while a project whose reference is `default` names no account and is left as it is — then removes the account. An account that shares the default configuration, or whose last change of it is incomplete, has its sharing turned off first, at once and under the account's lock as `set_account_sharing` does; that is refused with `account_still_sharing` while sessions of it run or start or it is being signed in (its login, or a sign-in to or sign-out of one of its MCP servers is running), with `account_sharing_in_progress` while a change of it runs, and with `account_sharing_failed` (sharing then stays turned off, incomplete) when it does not complete, each leaving the account in place. A session holding it is left alone: it already carries its own copy of the directory it launches with. Touches the account's config directory only when `trash_directory` (absent means false) is true: the directory is then moved to the system Trash (recoverable, never deleted outright) after sharing is turned off and before the record is removed, so when the move fails the request fails with `account_directory_trash_failed` and the account is kept for a retry. Judged once before anything is changed, so a refusal leaves everything as it was, and again under the account's lock, since the account can be repointed or the file system change between the first judgement and the lock (a refusal then leaves sharing turned off). Refused with: `account_has_running_sessions` while a session of the account has a process or is being launched, resumed or switched; `account_directory_protected` for the home directory, the root of a disk or a directory holding Octoboard's data; `account_directory_shared` while the directory is, holds or lies inside an agent's default configuration directory or another account's directory, or holds a registered project's folder (an account directory inside a project's folder is allowed); and `account_directory_trash_failed` when a path that decides it cannot be looked at (`cause` `unanswered`, `unreadable` or `other_unlooked`) or a sign-in could still write into the directory (`cause` `signing_in`: its login, or a sign-in to or sign-out of one of its MCP servers does not end within five seconds, or a sign-in of another account pointed at the same directory is running). A directory that no longer exists is skipped and the account removed as usual; a symlinked directory is moved as the link. Once the pre-check has passed, `start_account_login`, `sign_in_account_mcp_server` and `sign_out_account_mcp_server` for the account are refused with `account_being_removed` until the request ends (a login or MCP sign-in or sign-out started during the pre-check is ended later, not refused). Before the move the removal holds back the agent CLIs' short reads under the directory, which would recreate it, and waits for those running to end (without a time limit, a quota kick can take a minute), then judges the directory a last time immediately before the move. A short read held back meanwhile checks the directory again once the hold ends and, finding it moved, runs nothing: a quota read answers `quota_config_dir_missing`, a quota kick fails, a model listing is `models_command_failed`. Each look at a path is given five seconds. Broadcasts `settings_updated`, a `console_upserted` for every console whose reference was cleared, and a `project_upserted` for every project whose reference was cleared |
| `inspect_account_trash` | `account` | Replies with `account_trash_inspected`: what `delete_account` with `trash_directory` would do with the account's config directory now, judged before anything is changed exactly as that request judges it, and answered as data rather than a refusal; only quick looks are made, so one that outruns half a second leaves it `undecided`. Running sessions are not counted (`delete_account` still refuses them with `account_has_running_sessions`), and `delete_account` keeps all its refusals as the check for a state that changed since. `unknown_account` for an unknown account |
| `ping` | — | The client's heartbeat (see "The heartbeat"): answered with `ack`, changes nothing |
| `shutdown` | — | Terminates every session process (leaving them `interrupted`) and exits the daemon |
| `planned_stop` | — | Makes a planned stop (see "`POST /planned-stop`" below): every terminal is handed over to its holder with its screen saved, nothing is ended, and the daemon exits without starting another; answered with `ack` before the stop begins; refused with `holders_in_service` where the daemon leaves its next start to a service manager and a process holder it started runs inside its own systemd service (see "`POST /planned-stop`" below) |
| `handover_check` | `holder_floor` (string or `null`), `target_version` (string or `null`) | Replies with `handover_check`: the ids of the running sessions (`sessions`) and running shell terminals (`shell_terminals`) that a planned stop followed by a daemon adopting holders from `holder_floor` up to `target_version`, both included, would not carry over, which would end up interrupted or closed, and the ids of the shell terminals of holders not linked to yet that it would not carry over (`unreached_shell_terminals`). The desktop application asks it before every update restart, with the oldest holder version the new build adopts (its `holder::compat::FLOOR`, from the update's manifest) and the new build's version, to confirm what the restart would end. A terminal is counted when its holder's version lies outside that range or cannot be read, when it runs in the daemon itself (no holder is installed, so a planned stop ends everything), or when its terminal was not started in a holder. `known` is `true` only when both `holder_floor` and `target_version` are given and read as versions; otherwise nothing is known of what the next daemon adopts, every running terminal counts, and `known` is `false`. A holder not linked to yet counts by the version its registry entry names, and a session claimed for it counts too (one no record places in a holder always counts). The shell terminals of such a holder are not registered with the daemon, so whether one is busy is not known: they are taken from the records of the terminals held for it and listed apart, in `unreached_shell_terminals`. A shell terminal that has exited is not listed. Never refused |

### Daemon to client

| `type` | Fields |
|---|---|
| `hello` | `generation`, `daemon_version` — the first frame on every control connection, sent once, unprompted, before the `snapshot`: the protocol generation the daemon speaks and its release version. Its shape is frozen across generations; see "Versions and compatibility" |
| `snapshot` | `hosts`, `consoles`, `projects`, `sessions`, `trusted_directories`, `settings`, `providers`, `git_statuses`, `agent_availability`, `account_quotas`, `account_logins`, `account_sharing`, `agent_cli_statuses`, `daemon_update`, `home_dir`, `host`, `keep_awake_held`, `shell_terminals`, `remote_access`, `attachments?`, `message_queues?` — sent unprompted right after `hello` when a control socket connects, and again to a connection that fell too far behind the broadcasts. `providers` is every registered provider's descriptor data (`ProviderInfo`: `id`, `label`, `short_name`, `install_url`, `default_config_dir` relative to the home directory, the `detection_markers` that point a project's top level at it, the `capabilities` it declares, how its own interface names its quota windows as `quota_windows`, how its model ids are shown as `model_display`, whether it keeps a memory of its own and one launch can turn it off as `native_memory`, and the `settings` it declares, see "Provider settings" below), in the registry's order, which is the order every per-agent listing keeps; it does not change while the daemon runs. `git_statuses` is every `GitStatus` the daemon currently holds, empty on a fresh start — carried here, like the trusted directories, so a reconnecting client never has to ask for it separately. `agent_availability` is one entry per registered provider, each `not_determined` until the daemon's one-time login-shell snapshot for this run lands — see "Agent availability" below. `account_logins` is the logins that have started and not ended, empty when none runs — see "Account login" below. `account_sharing` is the sharing state of every account in `Settings.accounts`, as `account_sharing` sends it. `agent_cli_statuses` is the `AgentCliStatus` last held for each agent, empty until a check ends — see "Agent CLI versions" below. `daemon_update` is the daemon's own update as it stands (`DaemonUpdateStatus`), or null where this daemon does not update itself — see "Daemon updates" below. `account_quotas` is the plan quota last read for each account of every available agent, empty until the first readings land — see "Account quotas" below. `home_dir` is the daemon host's home directory — not the browser's, the two may be on different machines — so a client can show a path under it as `~/...`; it is `HOME`, or the user's entry in the system user database when `HOME` is unset or relative (on Windows `USERPROFILE`, or the profile directory `GetUserProfileDirectoryW` gives when that is unset or relative), and null when the home settled on that way is the filesystem root. `host` is the daemon host's own facts, and what a client gates on, `{os, path_style, file_links, trash, settings, keep_awake, application, export_projects}`: `os` is `macos`, `linux` or `windows`; `path_style` is `unix` or `windows`, how the host writes an absolute path; `file_links` is whether the host can make the file links configuration sharing needs (see `sharing_unavailable_on_host`); `trash` is `trash` or `recycle_bin`, how the host names the place a move to the Trash puts things; `settings` is `system_settings` or `settings`, what the host's own interface calls the app its system settings are changed in, for wording a setting to change there; `keep_awake` is whether the host can be held awake (Prevent sleep, see `Settings.keep_awake`): always true on macOS and Windows, and on Linux only when logind answered on the system bus when the daemon started, in which case a client offers the setting and otherwise does not; `application` is whether the daemon is a desktop application's own (one started it and it follows that application), false for a daemon that runs on its own (the server form): a client that is not that application's own window reads it to say where the installation on this host is managed, as for the clean-up before uninstalling, which `remote_access` does not tell, since the server form's daemon that serves the browser carries one too; `export_projects` is always true, saying the daemon reads `export_configuration`'s `projects`: absent from a daemon that predates it, which exports every project of the console whatever the request lists, so a client offers the choice of projects, and sends `projects`, only where it is true. Like `home_dir` they are the daemon's, not the client's: a client words what happens on the daemon's machine (a folder moved to the Trash, a path revealed) with `trash` and `settings`, never with its own platform's words, since the two may be different machines. Every absolute path the daemon sends (`Project.path`, a `cwd`, a `directory`, the `path` of a scope error) is a string in the host's native spelling; a client shows and returns it as given, and uses `path_style` only to split or shorten it for display. `host` was added within generation 2, and `trash`, `settings`, `application` and `export_projects` later within it: a client that does not know a field ignores it. `keep_awake_held` is whether the daemon is holding its host awake right now (the setting is on, its condition is met and the host granted the hold), false when not or when acquiring it failed; it is runtime state, never stored, and changes are announced by `keep_awake_held_updated`. `shell_terminals` is every `ShellTerminal` the daemon holds, running or exited, oldest first; with the records it is all a client needs to rebuild its terminals, so one that lagged loses nothing by the fresh snapshot it is sent. `remote_access` is where remote access stands (`RemoteAccess`) in a daemon that follows the desktop application and in the server form's daemon that serves the browser, null in any other daemon, so it does not tell the two apart (`host.application` does); see "Remote access" below. `attachments` (`AttachmentLimits`: `max_bytes`, `max_part_bytes`) is what a daemon that takes attached files allows; a daemon that predates them sends no `attachments`, and a client then offers no way to attach a file (see "Attaching a file"). `message_queues` is the composer queue of every session that has queued messages, as `session_message_queue` sends it; a daemon that predates the queue sends no `message_queues`, and a client then offers none (see "The composer queue") |
| `agent_availability_updated` | `agent_availability` — the whole list, one entry per registered provider, sent when the daemon's one-time determination of it lands, and again when an update of an agent's CLI (`update_agent_cli`) has ended and that agent's entry is not what it was; nothing else re-determines it during a run |
| `reset_credit_used` | `id`, `outcome` — the reply to `use_reset_credit`; `outcome` is `reset` (the credit was used and the windows that could be reset were), `nothing_to_reset` (no window of the account is eligible for a reset now; whether the credit is kept was not measured), `no_credit` (the account has no credit left) or `already_redeemed` (this request's idempotency key had already succeeded) |
| `account_mcp_inventory_read` | `id`, `inventory` — the reply to `read_account_mcp_inventory`: an `AccountMcpInventory`, see "Account MCP inventory" below |
| `account_mcp_server_auth_ended` | `id`, `outcome` — the reply to `sign_in_account_mcp_server` and `sign_out_account_mcp_server`, sent once the agent's CLI has ended: `{status, detail}`, see "Account MCP inventory" below |
| `account_quotas_updated` | `account_quotas` — the whole list, sent whenever a reading finishes, an account's reading is dropped (the account was repointed or deleted, was turned off with no session running on it, or was left with none when the last session on it stopped) or a used reset credit is taken out of its reading; see "Account quotas" below |
| `trusted_directories_updated` | `trusted_directories` — the whole list of trusted directory paths, sent when it changes |
| `keep_awake_held_updated` | `keep_awake_held` — whether the daemon is holding its host awake, sent when that changes (see `snapshot.keep_awake_held` and `Settings.keep_awake`) |
| `account_login_updated` | `login` — an `AccountLogin`, the account's whole login state, sent when it starts, moves on or ends; see "Account login" below |
| `agent_cli_status_updated` | `status` — an `AgentCliStatus`, the agent's whole status, sent when a check of its CLI ends and when an update of it starts or ends; see "Agent CLI versions" below |
| `daemon_update_status_updated` | `status` — a `DaemonUpdateStatus`, the daemon's whole update status, sent when a check starts or ends, when the download makes progress (at most every 256 KiB and about four times a second), ends or fails, and when the executable has been replaced; see "Daemon updates" below. Never sent by a daemon that does not update itself |
| `remote_access_updated` | `remote_access` — a `RemoteAccess`, where remote access stands, sent when either setting is turned on or off, the browser port is changed, the owner key is rotated, or a way in failed to open; see "Remote access" below. Never sent by a daemon whose snapshot carries no `remote_access` |
| `account_sharing` | `account`, `in_use?`, `idle_sessions?`, `progress?`, `failure?` — an account's whole sharing state, sent whenever any of it changes; each field is absent when it has nothing to say. `in_use` is `{sessions, signing_in}`: how many of the account's sessions work under its directory — in the middle of a turn, idle with background work running, waiting for the user's answer (a permission prompt, a question, a session request, or a screen of its agent's that only the user can answer, such as Claude Code's "Resume this conversation?", or a view of its Claude Code background agents), holding a message of Octoboard's that is queued, being written, or was left unsent in its input box (`message_not_sent`), or claimed (being started, resumed, switched or handed off, or having their parent changed) — and whether it is being signed in (its login, or a sign-in to or sign-out of one of its MCP servers is running): what `account_in_use` refuses a change for. `idle_sessions` is how many of its sessions are idle — at their prompt waiting for the user's next message, with nothing running in the background — which a change ends and resumes. `progress` is `{share, phase, done, total, item?}` while a change runs: its direction; `phase`, one of `waiting` (another account of the same agent is changing), `stopping` (ending the idle sessions), `changing` (the entries) and `resuming` (resuming those sessions), in that order, `waiting` and `stopping` left out when there is nothing to wait for or stop and `resuming` when nothing was stopped; the entries processed out of `total`, none before `changing` and all of them once `resuming`; and `item`, the entry being processed (an item of the catalog or, turning sharing off, the agent's id of a conversation being taken back), present only while `changing`, from the first entry on, absent while the change waits for short CLI reads. `failure` is `{share, cause, items, detail}`, the last change that failed since the daemon started (`cause` and `items` as in `account_sharing_failed`, `items` as an array), cleared when the next change records its choice (one refused or stopped before that leaves it). An account the client has been told nothing of is free; see "Sharing the default configuration" below |
| `settings_updated` | `settings` — the whole `Settings` record, sent when `update_settings` actually changes it, and also whenever the account list changes (`create_account`, `update_account`, `delete_account`, `set_account_disabled`, `set_default_account_name`, `reorder_accounts`, or a console dialog's save that repoints or mints one), and whenever `Settings.added_agents` changes (`add_agent`, `remove_agent`, `reorder_agents`, or the one-time fill described with `Settings.added_agents` under "Records"), and when `set_provider_setting` changes a stored choice |
| `console_upserted` / `project_upserted` / `session_upserted` | `console` / `project` / `session` — the whole record, under that key |
| `console_deleted` / `project_deleted` / `session_deleted` | `console` / `project` / `session` — the id of the record that was removed |
| `project_git_status` | `status` — one project's whole `GitStatus`, sent on every change, including every transition of `activity` (so an animated icon has something to follow) and every local re-read of the branch header (see "Daemon behaviour, per project"). Nothing is sent when a project is removed; the client drops its status along with it |
| `shell_terminal_upserted` | `shell_terminal` — the whole `ShellTerminal`, sent when one is created and whenever its title, `state` or `busy` changes |
| `shell_terminal_deleted` | `shell_terminal` — the id of a terminal that was closed, or ended with its project's removal |
| `shell_terminal_created` | `id`, `shell_terminal` — the reply to `create_shell_terminal`, the record of the terminal it started, also broadcast as `shell_terminal_upserted` |
| `project_git_rechecked` | `id`, `status` — the reply to `refresh_project_git_status`: the whole `GitStatus` the check that answers it ended with (`activity` `idle`), also broadcast as `project_git_status`; null when that check was abandoned before it ended (its project removed before it ran or reran, a panic) or had not ended within ten minutes, a bound past every step's own timeout, after which it goes on running and broadcasts its result as any check does |
| `project_branch_pulled` | `id`, `outcome` — the reply to `pull_project_branch`: what the pull did, tagged by `kind`. `{"kind":"up_to_date"}`: nothing was behind the upstream after the fetch (the branch may be ahead); `{"kind":"fast_forwarded"}`: the branch had no commits of its own and now sits on its upstream; `{"kind":"needs_merge","ahead":1,"behind":2}`: the branch has diverged and the request did not allow a merge, nothing was changed, the counts are those after the fetch; `{"kind":"merged"}`: the request had `merge: true`, the branch had diverged and the upstream was merged in with a merge commit |
| `session_notice` | `session`, `code`, `params`, `message`, `standing?` — something about a session the user has to be told that no status field carries: an injected capability that will not apply, a setting of theirs Octoboard had to work around, a message Octoboard accepted and could not deliver. Broadcast when it is found, which may be at launch or at any point in the session's life. A plain notice (`standing` absent) is stored nowhere, so a client that connects later does not see it. `standing: true` marks a condition of the session's running launch that lasts (an enhancement the launch runs without, say): the daemon also keeps it on the session's record, `Session.standing_notices`, until it is withdrawn or the process ends, so every client has it whenever it connects. A client that knows the flag shows a standing notice from the record, in the session's terminal area, and raises nothing for the event; an older client shows the event as it shows any notice. See "Coded messages" |
| `session_notice_withdrawn` | `session`, `code` — the last `session_notice` with `code` about `session` no longer holds, and a client still showing it drops it; one that is not ignores this. For a standing notice it is sent when its condition ends, and the `session_upserted` that follows no longer lists it in `Session.standing_notices`. Sent for `message_not_sent` when the agent reports a prompt sent after the message the notice was about, which says it was sent after all, and for `provider.codex.messages_held` when the wait ends: a held message goes in, the terminal takes it, Codex refuses it or does not confirm taking it, or the session's server stops. `detail`, present only then, narrows it to the notices of that code whose `detail` param is this: sent for `message_not_taken` and `message_not_delivered` when the agent reports sending that message within 10 minutes of the notice, which says it ran after all; the notices about other messages stand. Nothing stores it |
| `session_message_queue` | `session`, `messages` — the session's whole composer queue, `QueuedMessage`s in queue order, broadcast on every change to it; empty once nothing is queued, the session archived or deleted included. See "The composer queue" |
| `trust_prompt` | `session`, `agent`, `project`, `path`, `trust_dir` — a running session of a project is at its agent's folder-trust confirmation, which is asking whether `path` is trusted, and the project has no permission of its own (`trust_consent`) and its directory does not really lie under any of `trusted_directories` (see "Records"). `agent` is the one asking: Claude Code's workspace-trust screen, Codex's "Trust this folder?" (shown only inside a git repository, and recorded by Codex for the repository's root), or Grok Build's "Do you trust the contents of this directory?" (shown only where the folder holds content its trust gates, such as an `AGENTS.md`). `trust_dir` is the directory `confirm_trust` with `trust_parent_dir` would trust — the project's parent, as `path` spells it — or null when there is none to offer (it would be the filesystem root, the home directory or one containing it, the home directory cannot be determined, or `path` is not absolute), or when trusting it would not cover the project: `path` goes through a symbolic link that leads out of its parent, or the project's directory cannot be resolved within a few seconds; a client offers the choice only when it is not null. Broadcast once per confirmation, when it is recognised in the session's terminal output. A Codex or Grok Build confirmation also stops waiting once anything is typed into the session from a terminal, which is the person answering it there (Codex runs no hook after that); its prompt is then not sent again, and a `confirm_trust` for it gets `trust_not_waiting`. When the person answers Grok Build's in the conversation view, the entry Grok writes is carried into the user's own trust store all the same, with no permission of Octoboard's recorded; an answer that writes no entry (a decline) changes nothing, and a failure to carry one is a `trust_not_carried_over` notice. From launch, and while a confirmation is waiting, messages Octoboard itself writes into the session are held for as long as `send_message` would refuse one with `session_trust_pending`. Each client is also sent one for every confirmation still waiting under the same condition, with the same fields, right after every `snapshot` (on connect and on lag recovery), so a client that missed the broadcast is still asked; a client already holding the prompt ignores the repeat. A client that declines ("Not now") drops the prompt locally, and a later `snapshot` may ask again. With no client connected the confirmation simply stays for the person to answer in the conversation view. The client answers with `confirm_trust`, or leaves the confirmation alone. A console session's confirmation is pressed by the daemon without a prompt and without recording anything, because its working directory is the console's own; a project session's is when it meets the condition above the other way round. A client does not judge which prompts a trusted directory covers: that is the daemon's decision, made on the file system. It drops a queued prompt once a `session_upserted` shows that session with a status other than `waiting_user`, which is how a confirmation answered meanwhile — by Octoboard under a directory that has just become trusted, in the conversation view, or by another client — leaves its queue, and when a `session_notice` with code `trust_answer_failed` arrives for that session, since the confirmation is then left to the person in the conversation view. This relies on the daemon publishing the session as `waiting_user` before it broadcasts its prompt, and not broadcasting a prompt for a confirmation that is no longer waiting by then |
| `session_request` | `request_id`, `session`, `action`, `kind`, `console`, `project`, `agent`, `target`, `owner`, `reopened_owners`, `account`, `conversation`, `branches`, `model?`, `effort?`, `compatibility`, `scheduled_task?`, `extension?`, `prompt?`, `requested_at` | A session called `request_session`, `request_resume_session` or `claim_branches`, or a parent called `switch_session_account` or `handoff_session` while `auto_approve_account_switches` (for a switch) or `auto_approve_handoffs` (for a handoff) is off, or a console session or project coordinator called `create_scheduled_task`, `update_scheduled_task`, `set_scheduled_task_enabled`, `delete_scheduled_task` or `run_scheduled_task` while `auto_approve_scheduled_task_changes` is off, or a console session called one of the extension library tools that write (`add_extension_marketplace`, `remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`, `set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules`) while `auto_approve_extension_changes` is off, and its call is waiting for the user's answer. `session` is the requesting session, which may be a console session or a project session with or without a parent. `action` says what an approval does: `start` (a new session with no parent, from the requester's brief), `reopen` (the archived session that holds a conversation), `resume` (the interrupted session that holds it), `resume_record` (a new session with no parent, on an agent's own record of a conversation no session holds), `claim_branches` (the requesting project session made the responsible session of the branches in `branches`, which none is), `switch` (the parent's session `target` moved to another account of its agent), `handoff` (the parent's session `target` handed off to a new session of another agent), `create_scheduled_task`, `update_scheduled_task`, `set_scheduled_task_enabled`, `delete_scheduled_task` or `run_scheduled_task` (what the call's tool of that name does, described by `scheduled_task` below), `add_extension_marketplace`, `remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`, `set_extension_auto_update`, `set_extension_enabled`, `delete_extension` or `set_extension_rules` (what the call's tool of that name does, described by `extension` below); a client that does not know a value does not offer the request, and the daemon's timeout ends the call. `kind` is `project` or `console`, the kind of session it asked for, or of the session brought back, switched or handed off; `console` is the console that session would be in, and `project` the project it would be in, or null for a console session. `agent` is the agent it would run, or for `switch` the target's own; for the scheduled task actions `kind`, `console` and `project` are the task's target after the change (`project` null for a console task) and `agent` is the agent the task names, else the requesting session's own, which means no more than that for them. For `switch` and `handoff`, `target` is the session an approval acts on, which the requester owns, `account` the account asked for (a handoff's settled when the call was made; null for the agent's default account), and for `handoff` `model` and `effort` are what the requester asked for (absent when left out, null for the agent's own default); they are shown to the user, who may change the account, agent, model, effort and compatibility switches. `compatibility` carries only the held boolean values requested for a `handoff`; follow (`null`) entries are dropped. Other actions carry an empty map. For `reopen` and `resume`, `target` is the session an approval brings back, `owner` the session it reports to (null when it reports to the user, and an approval leaves it so), and `reopened_owners` the archived parents an approval brings back with it, topmost first, as they stood when the request was made; for `resume_record`, `account` is the account that holds the record (null for the agent's default account) and `conversation` the conversation's id as the agent writes it. Each of these is null, or empty for the list, where the action does not use it. `prompt` is the text the requesting agent wrote for the request, verbatim, shown to the user: for `start` its brief as handed to the new session (the rendered brief, without Octoboard's own opening paragraph of the new session's prompt), for `handoff` the `note` of the call, for `create_scheduled_task` the task's prompt and for `update_scheduled_task` the new prompt when the call names one other than the task's current prompt and it is not blank. It is absent, never empty, for the other actions (`reopen`, `resume`, `resume_record` and `switch` take no such text from the call) and where the call carries none; the name an archived session would be given is not sent. `scheduled_task` is present only for the scheduled task actions and is `{task?, launch?, prompt?, schedule?, enabled?, auto_archive?, catch_up_hours?, script?}` (each left out where the request does not carry it): `task` is the id of the task an approval changes, turns on or off, deletes or runs (absent for a create); `launch` is, for a create, the task's launch settings as they would be saved, after the daemon's checks (its `title` is the task's name, trimmed; the model and effort normalised; no `bound_to` for a console task) and, for an update, present only when the call changes the launch settings, then the whole launch as it would be saved (the update's launch replaces the task's whole); `prompt` is the prompt a create would save (blank for a task whose script's condition is `never`, which carries no event `prompt`), and for an update is present only when the call names a prompt other than the task's current one, as it would be saved (trimmed), blank where the call clears it; `schedule` is the schedule a create would save, and for an update is present only when the call changes it; `enabled` is what a create would save, and what `set_scheduled_task_enabled` sets; `auto_archive` is what a create would save, and for an update is present only when the call names it with a value other than the task's current one; `catch_up_hours` is, likewise, what a create would save and, for an update, present only when the call names a value other than the task's current one; `script` is, for a create of a task with a script step, the whole step it would save (`source`, `condition` and `timeout_seconds`, the script text or file and arguments in full), and for an update is present only when the call names a script step other than the task's current one, as the step it would save, or `null` where the call removes it; an update that moves the task also changes `project` (the target after the change), and carries nothing else of the move. A client that does not know a scheduled task action does not offer it. `extension` is present only for the extension library actions and is `{extension?, name?, kind?, marketplace?, marketplace_name?, plugin?, source?, format?, auto_update?, enabled?, rules?}` (each left out where the request does not carry it): `extension` is the package an update, automatic-update switch, on or off switch, delete or rules change acts on, with its `name`, `kind` and, for a marketplace's package, `marketplace` (while recorded) and `marketplace_name`; for `remove_extension_marketplace`, `marketplace`, `marketplace_name` and `source` name the marketplace; for `install_marketplace_plugin`, `marketplace`, `marketplace_name`, `plugin` and `name` (the plugin's name in the catalogue); for `add_extension_marketplace`, `source` as the call gave it and `format` (a provider's id) where the call named one; for `import_extension`, `source` is the path to import, as the call gave it; `auto_update` is what `set_extension_auto_update` sets and `enabled` what `set_extension_enabled` sets; `rules` is, for `set_extension_rules`, the rules that would replace the package's (empty for none) and, for an install or an import, the rules the new package would be given: those the call named, else the default ones (one rule matching every console's console and project sessions, of every agent). For these actions `kind`, `console` and `project` are the requesting console session's own and `agent` its own agent, which means no more than that: the library is the application's. `branches` lists the branches an approval would hand to the new session, as wire paths below `refs/heads/`: branches the requesting session is responsible for in the project's repository, checked when it asked; empty when the request transfers none. `requested_at` is epoch ms and orders requests oldest first. Broadcast once when the call is made, and re-sent to a client after every `snapshot` (on connect and on lag recovery) for every request still waiting, oldest first, after the `trust_prompt`s. A client already holding it ignores the repeat |
| `session_request_closed` | `request_id`, `reason` | The request is no longer waiting, and every client closes its dialog. `reason` is `approved`, `refused`, `timed_out` or `withdrawn`. `approved` means the user approved; it is announced before the session is started, not after one was started. `withdrawn` means the requesting session's process ended, its call's connection to the daemon was dropped (including the agent cancelling the call over MCP), or a later request from the same session replaced it (see "How a request ends" in `docs/product/session-requests.md`) |
| `session_records_inspected` | `id`, `presence` — reply to `inspect_session_records`, with `presence` one of `present`, `absent`, `unknown` |
| `session_interrupted` | `id`, `session`, `interrupted`, `status`, `note` — reply to `interrupt_session`. `interrupted` is `true` when the key was written and the turn ended within the wait (the session may already be `working` on a message its agent had queued); `status` is the session's status by then, and `note` says in prose what the caller is to know: that there was nothing to interrupt, that no key was sent because the terminal does not show a turn running, which keys went in when not all did, that the session still reads `working`, that a draft in Grok's composer was cleared, what may have become of the messages Octoboard wrote into the session during the cancelled turn, with their approximate count (Grok Build keeps them queued and runs them next as a new turn; Claude Code may have taken some into the cancelled turn and runs the rest next; Codex steered them into the turn the cancel threw away, so unless it had acted on them they are to be sent again), and when the input box still holds text afterwards — a prompt the agent put back that could not be cleared, or text that was there before the keys |
| `session_model_set` | `id`, `session`, `outcome`, `continued?` — reply to `set_session_model`. `outcome` is `unchanged` (the session had those values already and `reapply` was not sent: nothing was written or restarted), `recorded` (it had no process: the values wait for its next resume, and the model and effort its records showed it running are forgotten; also when `reapply` repeats values an interrupted session already held) or `restarted` (its process was ended and relaunched with them). `continued` comes with `restarted` only: `true` when the relaunch was sent the prompt to carry on with the turn the restart cut off or a usage limit had stopped, `false` when the session came back awaiting instructions |
| `session_history` | `id`, `session`, `messages`, `unavailable?` — reply to `read_session_history`. `messages` is the conversation in order, each `{speaker, text, turn, at?}`: `speaker` is `user` (typed by the user), `octoboard` (written into the session by Octoboard: a brief, a parent session's instruction sent with `instruct_session` or `resume_session`, a report, shared information, a "Message from Octoboard" notice) or `agent` (the agent's final reply to its turn). `turn` counts from 1; a `user` or `octoboard` message opens a turn and the `agent` message after it shares its number, and a turn with no reply has no `agent` message. `at` is milliseconds since the epoch when the record dated the line. Tool calls, reasoning, a turn's earlier replies, slash-command expansions and interruption notes are left out; a slash command the user invoked is a `user` message of the command as typed (`/name args`). `unavailable` is `true` (and `messages` empty) when the agent's record is not found or cannot be read; absent otherwise, so an empty `messages` without it is a session nothing was said in (including one that has had no conversation) |
| `session_conversation_subscribed` | `id`, `session`, `epoch`, `entries`, `has_earlier`, `pending` | Reply to `subscribe_session_conversation`: the latest page of entries in order, whether the conversation has entries before it, and the entries the agent is still producing. See "Following a session's conversation" |
| `session_conversation` | `id`, `session`, `epoch`, `entries`, `has_earlier` | Reply to `read_session_conversation`: a page of earlier entries in order |
| `session_conversation_changed` | `session`, `epoch`, `appended?`, `updated?`, `pending?` | What changed in a conversation this connection follows, sent to it alone, never broadcast, and without an `id`. `appended` holds new entries after the last one, `updated` entries the client holds that changed (each whole, named by its `seq`), `pending` the entries the agent is still producing, all of them: absent when they did not change, `[]` when there are none now. See "Following a session's conversation" |
| `session_conversation_replaced` | `session`, `epoch`, `entries`, `has_earlier`, `pending` | Sent as `session_conversation_changed` is: the conversation was rewritten, and the client drops what it holds of the session and takes this as the latest page, under the new `epoch` |
| `session_conversation_ended` | `session` | The daemon stopped following a conversation this connection follows (the session was deleted, or the daemon failed while reading it; a read error is no end: it is tried again at the next look, or, after a first read that failed part-way, once the file has changed). Sent to the connections subscribed to the session, never for a connection's own `unsubscribe_session_conversation`, and without an `id`. The subscription is gone and its place among the sixteen is free; the client may subscribe again, and a deleted session then answers `unknown_session`. See "Following a session's conversation" |
| `session_branches_inspected` | `id`, `items`, `processes?` — reply to `inspect_session_branches`, a list of `SessionBranchItem` (see "Branches and worktrees bound to a session"); `processes`, a list of `ProcessTree` (see "Process trees"), is present only when the request asked for them and there are some |
| `account_trash_inspected` | `id`, `outcome` — reply to `inspect_account_trash`; `outcome` is an object whose `status` is `ok` (the directory is there and may be moved), `missing` (nothing is at the path, so nothing would be moved and the removal still goes ahead), `protected` (`account_directory_protected`'s directories), `shared` (`account_directory_shared`: `kind` is `account` with the other account's `name` and `agent`, `default_account` with the `agent`, or `project` with its `name`) or `unlookable` (`account_directory_trash_failed`: `cause` is `unreadable` for the directory itself where known, `other_unlooked` where another account's, an agent's default or a project's path failed to be looked at at once, absent otherwise) or `undecided` (a look, or a path still stuck from one, did not answer within half a second, so nothing is said against the directory and `delete_account` judges it with its full time) |
| `processes_listed` | `id`, `trees` — reply to `list_processes`, a list of `ProcessTree` |
| `all_processes_listed` | `id`, `counts` — reply to `list_all_processes`, a list of `ProcessCount` (`project_id` or `session_id`, the one that is not absent; `trees`, how many; `memory_bytes`, the resident memory of their processes, summed) |
| `processes_stopped` | `id`, `ids`, `not_stopped?` — reply to `stop_processes`: the ids of the trees it stopped, and, present only when there are some, the processes it left running, each `{tree_id, pid, name, reason}`: the tree it was stopped with as the request named it, its pid, its name (empty when it cannot be read) and why, `access_denied` or `other` |
| `processes_kept` | `id`, `ids` — reply to `keep_processes`: the ids of the trees it kept |
| `project_removal_inspected` | `id`, `items`, `processes`, `inspection?` — reply to `inspect_project_removal`: `processes`, a list of `ProcessTree`, the project's processes its removal stops; `items`, a list of `SessionBranchItem`, the worktrees it held back among them, and the token they are kept under, when it held any back |
| `session_opened` | `id`, `session` — the reply to `open_session`, to an approving `answer_session_request` and to `handoff_session`, naming the session it started; for `open_session` it is `starting` (see there) |
| `agent_detected` | `id`, `agent`, `directory_exists?` — the reply to `detect_directory_agent` and `probe_git_remote`; `agent` is an agent name or null. `directory_exists` is a boolean included only for `detect_directory_agent` |
| `conversation_located` | `id`, `location` — the reply to `locate_conversation_to_resume`; `location` is tagged by `kind`: `archived_session` and `live_session` (with `session`, the id of the Octoboard session that records the conversation), `outside_project` (with `session`, the id of the session outside the project that records the conversation), `record` (with `agent` and `account`, an account id or null for the agent's default account) or `not_found` |
| `agent_models` | `id`, `agent`, `account`, `models`, `default_model?`, `default_model_source?`, `unavailable` — the reply to `list_agent_models`; `agent` and `account` echo the request. `models` is `[{id, name, efforts, version?, available?}]`, `default_model` is the model a session of the account gets when no setting names one (left out when the agent's own default applies), `default_model_source` says where it came from (`configured` or `best_available`, left out with it) and `unavailable` is null or a coded reason (`{code, params, message}`, worded as an `error` is); see "Agent models" below |
| `dir_listing` | `id`, `path`, `entries`: `[{name, path, is_git_repo}]` — only directories are listed |
| `project_source` | `id`, `source` — the reply to `get_project_source`; `source` is a `ProjectSourceInfo` (see "Browsing a project") |
| `project_dir` | `id`, `project`, `worktree`, `path`, `root_id`, `entries`, `complete` — the reply to `list_project_dir`. `project`, `worktree` and `path` echo the request; `root_id` is the identity of the directory the listing was scoped to; `entries` are `BrowseEntry` records in byte order of their names' wire forms; `complete` is false when the listing was cut at a budget or an entry could not be read |
| `project_file_matches` | `id`, `project`, `query`, `paths`, `ignored?`, `complete` — the reply to `search_project_files`. `project` and `query` echo the request; `paths` are canonical wire paths relative to the project, sorted in byte order; `ignored` (present only when not empty) are the `paths` Git ignores, which only a search with `include_ignored` can have. `complete` is false when traversal was cut short or an entry or subtree could not be read |
| `project_content_matches` | `search`, `project`, `matches` — a batch of a content search's matching lines, sent after the `ack` to `search_project_content` as the search finds them, in no particular order. `search` and `project` echo the request. Each `ContentMatch` is `{ path, line, text, text_start, ranges, clipped_end }`: `path` a wire path relative to the project, `line` counted from 1, `text` the line without its line ending, read as UTF-8 with replacement characters and clipped to about 250 characters around its first match, `text_start` where `text` starts in the whole line, and `ranges` every match in the line as `{ start, end }`. Both are UTF-16 code unit offsets in the whole line as `text` reads it (a JavaScript string's indices, `end` exclusive), so a range's place in `text` is its offset less `text_start`, and a range may lie partly or wholly outside the clipped text; `clipped_end` says whether `text` leaves out the end of the line. Goes to the asking socket only |
| `project_content_search_ended` | `search`, `project`, `matches`, `files`, `complete`, `stopped_by?` — the last event of a content search: `matches` counts every match in the lines sent, `files` the files they are in. `complete` is false when a bound ended the search, named by `stopped_by` (`time`, `matches`, `bytes_read`, `result_bytes`), or when some file or folder could not be read, or the search failed after its `ack` (no `stopped_by`, and after a failure no counts). A client takes a `stopped_by` it does not know as an incomplete search with no bound named. Not sent for a search that a newer one in its slot superseded, or whose connection closed. Goes to the asking socket only |
| `project_file` | `id`, `project`, `worktree`, `path`, `source`, `file` — the reply to `read_project_file`. `project`, `worktree` and `path` echo the request; `source` is the `ContentSource` the body was read from and `file` the `FileContent` |
| `path_link_file` | `id`, `path`, `version`, `file` — the reply to `read_path_link`. `path` echoes the request, `version` is the live file's version at the read and `file` the `FileContent` |
| `file_range` | `id`, `offset`, `size`, `version`, `data`, `launchable?` — the reply to `read_file_range`. `data` is the base64 of the bytes read from `offset`, empty at or past the end; `size` and `version` are the file's at this read; `launchable`, present only when true, says the file has an executable bit (none on Windows, which runs a file by its extension); what a name says the system would run is for the client to judge by the system that opens the copy, since the lists differ by system |
| `reply_part` | `id`, `reply`, `offset`, `total`, `data` | One part of a browse reply delivered in parts: the reply to a browse request that carried `part_bytes` and whose reply is larger, and to each `read_reply_part`. `reply` is the handle of the reply the daemon holds, `total` the length in bytes of its serialized form, and `data` the base64 of its bytes from `offset`, empty at or past the end. Joined in order, the parts are the UTF-8 text of the reply as it would have been sent whole, the asking request's `id` included (see "Reading a reply in parts") |
| `project_changes` | `id`, `project`, `worktree`, `head`, `changes`, `complete` — the reply to `list_project_changes`. `project` and `worktree` echo the request; `head` is the commit the staged changes are against, null before the first commit; `changes` are `ChangeEntry` records in the order `git status` gives them; `complete` is false when the list was cut at a budget |
| `project_change` | `id`, `project`, `worktree`, `group`, `head`, `old`, `new`, `patch` — the reply to `read_project_change`. `project`, `worktree` and `group` echo the request; `head` is the commit a staged change was read against (null before the first commit, and for the other groups); `old` and `new` are `SideRead` records; `patch` is a `FileContent` holding the change's unified patch as `git` writes it, null when none is made |
| `project_branches` | `id`, `project`, `branches`, `complete` — the reply to `list_project_branches`. `branches` are `BranchInfo` records in byte order of their names; `complete` is false when the list was cut at a budget; `default_branch` is an `UpstreamInfo`, absent when there is none to give (see "Comparing two branches"); `upstreams_complete` is false, and otherwise absent, when the upstream lookup was past a budget and the main working copy's branch may lack its `upstream`, or the list its `default_branch`, as a result |
| `project_comparison` | `id`, `project`, `left`, `right`, `base`, `changes`, `complete` — the reply to `compare_project_branches`. `left` and `right` are `ComparisonEndpoint` records: each branch as the request named it (with `remote: true` for a remote-tracking `left`, and `empty: true` for a `left` that is the empty tree) and the commit it was resolved to; `base` is the full id of the two commits' merge base (the commit itself when both are at one); `changes` are `ChangeEntry` records of the `committed` group, in the order `git` gives them; `complete` is false when the list was cut at a budget |
| `project_comparison_change` | `id`, `project`, `left`, `right`, `base`, `old`, `new`, `patch` — the reply to `read_project_comparison_change`. `left`, `right` and `base` echo the request; the old side was read from `base` and the new side from `right`'s commit; `old`, `new` and `patch` are as in `project_change` |
| `project_change_bodies` | `id`, `project`, `worktree`, `group`, `old`, `new` — the reply to `read_project_change_bodies`. `project`, `worktree` and `group` echo the request; `old` and `new` are `SideRead` records, each `present` with its whole body in `file` or `absent`, never `out_of_scope` |
| `project_comparison_change_bodies` | `id`, `project`, `left`, `right`, `base`, `old`, `new` — the reply to `read_project_comparison_change_bodies`. `left`, `right` and `base` echo the request; `old` and `new` are as in `project_change_bodies` |
| `project_commits` | `id`, `project`, `base`, `tip`, `commits`, `complete`, `commits_complete` — the reply to `list_project_commits`. `base` and `tip` echo the request; `commits` are `CommitChanges` records, newest first; `complete` is false when their changes were cut at a budget, and `commits_complete` when there were more commits than are listed |
| `project_commit_change` | `id`, `project`, `commit`, `parent`, `old`, `new`, `patch` — the reply to `read_project_commit_change`. `commit` and `parent` echo the request; the old side was read from `parent` (the empty tree for none) and the new side from `commit`; `old`, `new` and `patch` are as in `project_change` |
| `project_commit_change_bodies` | `id`, `project`, `commit`, `parent`, `old`, `new` — the reply to `read_project_commit_change_bodies`. `commit` and `parent` echo the request; `old` and `new` are as in `project_change_bodies` |
| `configuration_exported` | `id`, `document` — the reply to `export_configuration`; `document` is a configuration document (see "Configuration export") |
| `configuration_inspected` | `id`, `settings?`, `settings_sections`, `accounts?`, `consoles`, `settings_versions` — the reply to `inspect_configuration`; `settings` is what the document's application settings are and what they are on this machine now (a key the document does not carry is given as this machine's value, so it reads as no change); `settings_sections` lists the sections of Settings the document carries, in Settings order, empty when it has no `settings`; `accounts` is what importing the document's accounts would do (present when the document carries them); one `InspectedConsole` per console of the document, in its order (see "Configuration import"); `settings_versions` is the version of every settings field (see "Checked writes"), read before the current values it shows, for `import_configuration` to carry back |
| `configuration_imported` | `id`, `settings_applied?`, `settings_error?`, `clone_dir_applied?`, `accounts?`, `consoles` — the reply to `import_configuration`; `settings_applied` holds the settings of the sections listed in `apply_settings` that were applied, and is absent when none were asked for or could not be applied, in which case `settings_error` says why; `clone_dir_applied` is the default clone directory that was written, which happens before the rest of the settings and so stays when `settings_error` is set, and is absent where there was none to write or this machine's own was kept; `accounts` is what came of the accounts and is present only when `apply_accounts` was sent; one `ImportedConsole` per console of the document, in its order (see "Configuration import") |
| `configuration_import_progress` | `import_id`, `item`, `state`, `error?` — where one item of a running `import_configuration` stands, broadcast to every client (a client keeps the events whose `import_id` is the one it sent; nothing else tells the clients apart). `item` is `{kind: "console", console}`, `{kind: "project", console, project}` (indexes into the document, as in `resolutions`), `{kind: "account", agent, account}` (as in `account_resolutions`), `{kind: "clone_dir"}` (the default clone directory), `{kind: "agent_settings"}` (the Agent accounts settings) or `{kind: "settings"}` (the application settings without those two). `state` is `waiting`, `creating`, `cloning` (a project whose choice is `clone`, in place of `creating`), `done`, `failed` (with `error`, the failure the result reports for the item) or `not_attempted` (a project whose console could not be created). See "Configuration import" below |
| `page_list` | `id`, `session_id`, `pages` — oldest first. Pages are not in `snapshot`: one carries its whole component tree, and only the session on screen needs its pages, so the panel asks (and so does the window for a project session it has selected, to know whether the Report panel has anything to show). Asking again after every `snapshot` is what keeps it correct across a `page_created` a lagging client never received: such a client is sent a fresh snapshot in place of the events it missed, on the socket it already has |
| `session_skills_listed` | `id`, `session`, `skills` — the reply to `list_session_skills`: a list of `SessionSkill`, see "Session skills" below |
| `pasted_image_saved` | `id`, `path` | The reply to `save_pasted_image`: `path` is the absolute path of the file the image was saved as, spelled as the daemon's host writes paths |
| `pasted_image_upload_created` | `id`, `upload` | The reply to `create_pasted_image_upload`: `upload` is the handle its parts and its `save_pasted_image` name, valid on this connection only |
| `attachment_saved` | `id`, `path` | The reply to `save_attachment`: `path` is the absolute path of the file the attachment was saved as, spelled as the daemon's host writes paths |
| `attachment_upload_created` | `id`, `upload` | The reply to `create_attachment_upload`: `upload` is the handle its parts and its `save_attachment` name, valid on this connection only |
| `queued_message_created` | `id`, `message` | The reply to `create_queued_message`: `message` is the new queued message's id |
| `native_apps` | `id`, `agents` — the agents whose desktop application is installed; `sessions_seen`, `sessions_unseen?` — the asked sessions whose conversation the applications can see, and those they may not (absent when none), the reply to `probe_native_apps` |
| `path_links` | `id`, `links` — one `{path, kind, view?, viewer_only?}` per asked path, in order, `path` as asked, `kind` `file`, `directory` or `none`, `view` (`{worktree?, path}`) and `viewer_only` (present only when true: the host never opens the file) as `probe_path_links` describes |
| `page_created` | `page` — the whole record. A session pushed a page with `show_page` |
| `page_submission` | `session_id` (the session that pushed the page), `page`, `submission`, `submission_revision` — `submission` is an object while the page's form is submitted, sent when the daemon accepts the submission for delivery, before the message is written, and `null` when the delivery certainly failed and the page can be submitted again (see `submit_page`); `submission_revision` is the page's revision of it as the store gave it (`Page.submission_revision`). A client applies it only over an earlier revision, so it is idempotent and a late one does not undo a later change; one naming a page the client does not hold yet, in a session whose `list_pages` it has asked for or whose pages it holds, is kept until that page's `page_created` or `page_list` arrives, and applied to it the same way |
| `pages_deleted` | `session_id` (the session that pushed them), `pages` — the ids withdrawn with `delete_pages`, or by the daemon when the session took the worker role (see "MCP tools"), never empty. A client drops them from its list for that session, and applies it idempotently: it may name an id the client does not hold, one it already dropped or one whose `page_created` has not arrived yet (a later `pages_deleted` then drops that one) |
| `extension_list` | `id`, `extensions` — the extension library, every package (`ExtensionPackage`: `id`, `kind` `skill` or `plugin`, `origin` `marketplace`, `import` or `built_in`, `name`, `description?`, `skills` (the skills the current version holds, read from the package when it was stored: a skill package's one skill, or the skills in a plugin's `skills/<dir>/SKILL.md` directories, each `{ name, dir, description? }`, `name` and `description` as its `SKILL.md` states them, the name else its directory's, and `dir` the skill's directory below the package, `/`-separated (empty for a skill package's skill, at the package's top; absent from a daemon that predates it); empty for a plugin with none), `version?` (the current version's), `auto_update`, `enabled` (false for a package turned off, which reaches no session), `disabled_skills?` (the names of a plugin's skills turned off on their own; absent where none is), `created_at`, `current_version` (a version's id), `versions`, each `{ id, version?, path, installed_at }` with `path` the version's directory on the daemon's host, `marketplace?` (the id of the recorded marketplace it was installed from) and `marketplace_name?` (that marketplace's name, kept after it is removed)), built-in packages first, then a marketplace's, then imported ones, each by name: the reply to `list_extensions`, and broadcast with no `id` whenever a package is imported, installed, updated, deleted, has its automatic updates, itself or one of its skills turned on or off or an old version removed, or its marketplace removed. The library is not in `snapshot`; a client that keeps it asks again after every `snapshot` |
| `extension_imported` | `id`, `extension` — the reply to `import_extension`: the package as recorded |
| `extension_files` | `id`, `extension`, `files` — the reply to `list_extension_files`: each file and directory as `{ path, kind, size? }` (`kind` `file` or `directory`, `size` a file's bytes), sorted by path |
| `extension_file_read` | `id`, `extension`, `file` — the reply to `read_extension_file`: the file's body as a project file's is read (`size`, `kind`, `media_type`, `text`, `data`, as `file_content` carries it: text as `text`, any other file base64 in `data`, a recognised image with its `media_type`) with `path` and `truncated`; a file over 512 KiB is read in part: its start as `text` where that is text (`truncated` set, `size` the file's whole), and with no `data` where it is not |
| `extension_marketplace_list` | `id`, `marketplaces` — every plugin marketplace (`ExtensionMarketplace`: `id`, `name` (its catalogue's), `format` (the id of the provider whose catalogue format it is read in), `source` (an absolute folder or a git URL), `revision?` (the git commit last read; absent for a folder that is no git repository), `refreshed_at`, `created_at`), by name: the reply to `list_extension_marketplaces`, and broadcast with no `id` whenever one is added, refreshed or removed. Not in `snapshot`; a client that keeps it asks again after every `snapshot` |
| `extension_marketplace_added` | `id`, `marketplace` — the reply to `add_extension_marketplace`: the marketplace as recorded |
| `extension_marketplace_refreshed` | `id`, `marketplace` — the reply to `refresh_extension_marketplace`: the marketplace as now recorded |
| `marketplace_plugins_listed` | `id`, `marketplace`, `plugins` — the reply to `list_marketplace_plugins`: each plugin as `{ name, description?, version?, installable, extension? }`, `version` the catalogue's or, for a path inside the marketplace, the plugin manifest's, `installable` false for a source Octoboard does not install (an npm package, a path leading out), `extension` the id of the library's package installed from it |
| `extension_installed` | `id`, `extension` — the reply to `install_marketplace_plugin` and `install_extension_update`: the package as now recorded |
| `extension_updates_checked` | `id`, `updates` — the reply to `check_extension_updates`: each package offered another version as `{ extension, version?, latest_version? }` |
| `extension_rules` | `id`, `extension`, `rules`, `revision`, `max_rules` — the assignment rules of the package `extension`, in order, each `{ console_id?, session_kinds, agents? }` as `set_extension_rules` takes them: the reply to `get_extension_rules` and `set_extension_rules`, and broadcast with no `id` whenever a package's rules change: a replacement, or a console deletion taking a rule naming that console. `revision` moves on at every such change: a client names it as `set_extension_rules`' `base_revision` so as not to overwrite a change it has not seen, and of two announcements keeps the one with the higher revision. `max_rules` is the most rules a package has. A rule goes with its package when the package is deleted, with no broadcast; a client that keeps rules drops a package's when `extension_list` no longer lists it |
| `memory_list` | `id`, `scope`, `memories` — the reply to `list_memories`: the memory's `MemoryScope` (`{ "kind": "console", "console_id" }` or `{ "kind": "place", "host_id", "path" }`) and its index, the most recently updated first, each entry (`MemoryIndexEntry`: `id`, `summary`, `local`, `created_at`, `updated_at`, `updated_by`, `version`) without its `content`. A memory is not in `snapshot`; a client that keeps the list asks again after every `snapshot`, which is what keeps it correct across a `memory_saved` or `memories_deleted` it was too far behind to receive |
| `memory_content` | `id`, `entry` — the reply to `read_memory`, the entry in full |
| `memory_saved` | `entry` — the whole entry (`MemoryEntry`: `scope`, `id`, `summary`, `content`, `local`, `created_at`, `updated_at`, `updated_by`, `version`): it was created or updated by a session's `save_memory` tool or a client's `save_memory`. A place's entry concerns every project at that place, whatever its console. Broadcast in the order the writes were made, deletions included |
| `memories_deleted` | `scope`, `memories` — the ids of the entries of that memory deleted by a session's `delete_memory` tool, or a client's `delete_memory`, `delete_memories`, `delete_orphaned_memory`, `delete_orphaned_memories` or a `delete_project` with `delete_memory`; never empty |
| `orphaned_memory_list` | `id`, `places` — the places whose memory no project is at any more, each `{ host_id, path, entries, updated_at }` (`entries` at least one, `updated_at` its latest entry's), the most recently updated first: the reply to `list_orphaned_memories`, and broadcast with no `id` whenever it may have changed (a project removed, alone or with its console, a project added at a place with memory, a place's memory deleted, the memory left behind deleted) |
| `scheduled_tasks_listed` | `id`, `tasks`, `time_zone` — the reply to `list_scheduled_tasks`: every `ScheduledTask`, oldest first, and the IANA name of the time zone schedules are read in, the daemon machine's own local zone as it is when the list is sent (`Europe/Berlin`), or `null` whenever that zone has no IANA name (one given as a POSIX rule, or the fallback that behaves as UTC when the machine's zone cannot be determined); schedules are then read in that zone as the daemon resolved it. A client shows and enters a schedule's times in the named zone. Scheduled tasks are not in `snapshot`; a client that shows them asks again after every `snapshot`, as the report panel does for its pages |
| `scheduled_task_saved` | `id`, `task` — the reply to `create_scheduled_task`, `update_scheduled_task` and `set_scheduled_task_enabled`: the `ScheduledTask` as stored, which `scheduled_task_upserted` also brings every client |
| `scheduled_task_upserted` | `task` — the whole `ScheduledTask`, created or changed |
| `scheduled_task_deleted` | `task` — the id of a scheduled task `delete_scheduled_task` deleted. The tasks of a deleted console or project go with it and are not announced one by one: a client drops a console's tasks on `console_deleted` and a project's on `project_deleted` |
| `scheduled_task_runs_listed` | `id`, `task`, `runs` — the reply to `list_scheduled_task_runs`: the task's kept `ScheduledTaskRun`s, most recent first |
| `scheduled_task_run_added` | `run` — a `ScheduledTaskRun` just recorded, started, failed or with its script's condition not met; every client is also sent the task's `scheduled_task_upserted` with its new `last_run_at`. A client raises the system notification of the run's outcome from this, where the outcome's `notify_scheduled_task_*` setting is on |
| `ack` | `id` |
| `daemon_update_check` | `id`, `started`, `last_check_at` — reply to `check_daemon_update`: whether it started a check (`started`) and, when it did, the `last_check.at` of the status as it started (null for none), so that the check's end is the status whose `last_check.at` is another (or `phase` `installed`, when an update installed meanwhile is learned of instead); null when nothing started |
| `daemon_update_started` | `id`, `started_at` — reply to `update_daemon`: the `install.started_at` of the download it started, by which a client tells that install's end from another's |
| `handover_check` | `id`, `known`, `sessions`, `shell_terminals`, `unreached_shell_terminals` — reply to `handover_check`: whether the range it was asked about was given and read (`known`), and the ids of the running sessions, of the running shell terminals the daemon runs, and of the shell terminals of holders not linked to yet, that a planned stop would not carry over |
| `error` | `code`, `params`, `message`, `id?` — a failure of a request (carrying its `id`) or, with no `id`, one that belongs to no request. See "Coded messages" |

### Coded messages

Everything the daemon sends for the user to read — every `error` and every `session_notice` — carries a stable `code`
and `params`, an object of named string values. A client words the message from them in its own language; the daemon
never translates. `message` is the same text in English: it is what a client shows for a code it does not know (a
daemon newer than the client), so it must always be shown whole, never parsed. A code never changes its meaning or its
params; a new reading gets a new code.

A param named `console`, `project`, `session`, `owner` (a session) or `shell_terminal` is that record's id, and a
client shows the record's current name instead (the raw value only when it does not know the record). A param named
`count` is a number, sent as text, which a client uses to pick the singular or plural wording. Every other param is
text to be shown as is: a path, an agent's name, an operating-system or `git` message that cannot be translated.

A param named `agent` is therefore the provider's label (`Codex`, its descriptor's `label`), as the daemon words it in
`message`, in every code but one: `provider_unsupported`, which a client acts on rather than only shows, carries the
provider's wire id (`codex`) instead, and a client words it with the name it holds for that id. A param named
`agent_id` is likewise the provider's wire id, which a client acts on rather than shows.

A code only one provider raises is namespaced `provider.<id>.<code>` (`provider.grok.home_not_initialized`,
`provider.grok.sandbox_unsupported`, `provider.codex.login_busy`, `provider.codex.unarchive_failed`,
`provider.codex.native_program_missing`, `provider.antigravity.user_config_unusable`, and the notices `provider.claude.workspace_untrusted`,
`provider.codex.messages_held` and `provider.codex.hooks_left_out`), and is declared by that provider's descriptor beside its other facts. A code raised by core code, whichever provider it concerns, is not
namespaced.

A failure that is not meant to be read in detail — an unexpected one with no meaning of its own — is `internal_error`
with the text as its `detail`.

A client also branches on some codes, instead of only showing them:

- `session_already_running` and `session_already_starting` both mean a launch was refused because the session is
  already running or being started. A client's own double click produces them and is not worth showing.
- `trust_directory_too_broad`, `trust_path_not_absolute` and `trust_home_unknown` mean no parent directory can be
  offered to trust, and `trust_directory_unreachable` that it could not be checked in time: in all four, nothing was
  answered and the dialog stays open.
- `trust_not_waiting` means nothing is wrong: the confirmation is no longer waiting, and a client shows nothing.
- `interaction_not_waiting` means the prompt answered is no longer up: answered already, in the terminal or by another
  client, or replaced. A client drops its answer form and shows the session as it now is.
- `session_request_answered` means nothing is wrong and a client shows nothing; `session_request_not_waiting` is shown
  after an approval and ignored after a refusal.
- `request_superseded` means a browse request was given up for a newer one in its slot, which the client asked for;
  a client shows nothing.
- `source_changed` means what was being read changed while it was read; reading it again gets a consistent copy.

`error` codes:

| `code` | `params` | Meaning |
|---|---|---|
| `unreadable_request` | `detail` | The frame is not a request the daemon can read |
| `remote_access_unavailable` | — | `set_remote_access`, `set_browser_access`, `rotate_owner_key` or `set_remote_access_port` was sent to a daemon that offers no remote access (`snapshot.remote_access` is null), remote access to the server form's daemon, a rotation while neither remote access nor browser access is serving, or browser access or a port to a daemon that serves the browser at no port of its own |
| `remote_access_refused_to_browser` | — | `set_remote_access`, `set_browser_access`, `rotate_owner_key` or `set_remote_access_port` came over a connection the owner key opened: the settings are changed with the launch key, by the application's own window or, for browser access, by `octoboardd browser`; the server form has no window, so there `octoboardd browser` alone changes browser access |
| `store_write_failed` | `cause`, `detail` | SQLite could not read or write Octoboard's own database (`octoboard.db` in the data folder), for a cause the user can fix; any request that reads or writes a record can be answered with it. `cause`: `access` (the data folder or the file is read-only, or access is denied), `disk_full` (no room to grow the file) or `other` (the file could not be opened, which a disk too full for SQLite's journal also causes; any `SQLITE_IOERR`, the system failing a read, write, sync or lock of the file; or the file moved or deleted while open, `SQLITE_READONLY_DBMOVED`); a client treats a cause it does not know as `other`. `detail` is SQLite's own text, which names no operating-system error. Failures of the agents' own databases are never this code |
| `internal_error` | `detail` | Any other failure |
| `unknown_console` / `unknown_project` / `unknown_session` / `unknown_page` / `unknown_shell_terminal` | `console` / `project` / `session` / `page` / `shell_terminal` | The record is not there |
| `unknown_scheduled_task` | `task` | No scheduled task has that id |
| `queued_message_not_found` | `session`, `message` | No message of the session's composer queue has that id: never queued, or sent, withdrawn or dropped since |
| `queued_message_sending` | `session`, `message` | The queued message is being handed to delivery: it cannot be edited or have its mode changed, nor be withdrawn once it is being written |
| `scheduled_time_passed` | `run_at` | A one-off schedule's time (in milliseconds since the epoch) is not in the future, in `create_scheduled_task`, or in `update_scheduled_task` when it gives `schedule` |
| `field_required` | `field` | A request lacks a field its kind needs, named as on the wire |
| `field_too_long` | `field`, `limit` | A project name or description exceeds its character limit after trimming; `limit` is the decimal character count |
| `conflicting_fields` | `first`, `second` | A request names two fields that exclude each other, as on the wire |
| `invalid_launch_setting` | `agent`, `field`, `value` | A model or effort (`field` is `model` or `effort`) the agent does not offer, in `update_console`, `update_project`, `add_project` or `open_session` |
| `invalid_remote_url` | `url` | Raised by the console session's `add_project` tool only, so no client receives it: a `git` URL that is not an http(s), ssh or git remote, or carries credentials; `url` has any credential removed |
| `console_has_running_sessions` / `project_has_running_sessions` | — | Deleting needs the sessions archived first |
| `project_directory_shared` | `project` | Moving a deleted project's directory to the Trash would take another project's files or repository, or might, since that project's path could not be resolved (an I/O error other than a refused permission, no inode, no answer in time); `project` is that project's name |
| `project_directory_protected` | `path` | The directory is the home directory, the root of a disk, or holds Octoboard's data; the project is kept |
| `project_directory_trash_failed` | `path`, `detail`, `cause?` | The directory could not be moved to the Trash, or it, the home directory or Octoboard's data directory could not be resolved (the directory itself unreadable, an I/O error, no inode, no answer in time) to tell what moving it would take along; the project is kept. `cause` is `unanswered` where one of them gave no answer in time, `unreadable` where permission to read the directory itself (or what a link there leads to) was refused, and absent otherwise (another I/O error, a file system that reports no inode) |
| `account_has_running_sessions` | `account`, `name`, `sessions` | A `delete_account` with `trash_directory` while a session of the account has a process or is being launched, resumed or switched, since its directory holds what they run on; `sessions` is how many. Nothing was changed |
| `account_directory_shared` | `kind`, `name?`, `agent?` | Moving a removed account's directory to the Trash would take files that belong to something else: `kind` is `account` (another account's directory is, holds or lies inside it; `name` and `agent` name that account), `default_account` (an agent's default configuration directory is, holds or lies inside it; `agent`) or `project` (it holds a registered project's folder; `name`). The account is kept |
| `account_directory_protected` | `path` | The account's directory is the home directory, the root of a disk, or holds Octoboard's data; the account is kept |
| `account_directory_trash_failed` | `path`, `detail`, `cause?` | The directory could not be moved to the Trash, or a path that decides whether it may be could not be looked at, or a sign-in could still write into the directory; the account is kept. `cause` is `unanswered` where the directory itself, the home directory or Octoboard's data directory gave no answer in time, `unreadable` where permission to read the directory itself was refused, `other_unlooked` where whether the directory holds or overlaps another account's directory, an agent's default directory or a project's folder could not be told (no answer in time, or it could not be looked at), `signing_in` where its login, or a sign-in to or sign-out of one of its MCP servers did not end within five seconds or a sign-in of another account pointed at the same directory is running, and absent otherwise |
| `session_has_running_sessions` | `count`, `sessions`, `session_ids` | Archiving a session while sessions under it (bound to it, or to a project coordinator bound to it) have a process running, whatever their status; `count` is how many, at both levels, and `sessions` their titles, comma separated as plain fallback text. `session_ids` is a JSON array of their IDs, encoded as a string like every param, so clients can resolve current names and render each separately without parsing user-provided titles |
| `path_not_absolute` | `path` | A project path that is neither absolute nor `~`-relative |
| `path_not_found` | `path` | A directory the request names does not exist |
| `path_not_a_directory` | `path` | The path is not a directory |
| `path_already_exists` | `path` | A clone's target directory exists already |
| `directory_unreadable` | `path`, `detail` | A directory exists but cannot be looked at or read (on macOS, file access to its volume is not granted) |
| `directory_unreachable` | `path` | A launch's working directory is not reachable by the daemon |
| `no_repositories_found` | `path` | No git repository directly under a parent directory |
| `all_projects_already_added` | — | Every directory found is already a project of the console |
| `repository_name_missing` | `url` | A clone URL has no repository name in it |
| `git_clone_failed` | `detail` | `git clone` failed; `detail` is its own message |
| `git_remote_unreachable` | `detail` | `probe_git_remote` could not read the remote; `detail` is `git`'s own message |
| `config_dir_not_absolute` | `agent` | An account's config directory is neither absolute nor `~`-relative; `agent` is the agent's name |
| `config_dir_unreachable` | `agent`, `path` | A session's pinned config directory has gone, which refuses the launch — only a session that has a conversation on the agent's side (`Session.has_conversation`); a new session, or one with no conversation yet, launches into it instead (Claude Code creates the directory itself; Octoboard creates it for Codex, and refuses a new Codex session with this code when it cannot) |
| `conversation_not_followed` | `session` | A `read_session_conversation` named a session this connection does not follow (it never subscribed, unsubscribed, or was sent `session_conversation_ended`), or one whose feed the daemon had stopped following when it took the read (`session_conversation_ended` follows the reply). Nothing was read |
| `conversation_subscriptions_exceeded` | `session`, `limit` | A `subscribe_session_conversation` for a session the connection did not follow already, while it follows the most it may (16). The `limit` is that number. Nothing was followed |
| `provider_unsupported` | `agent` (the provider's id), `operation` (`sign_in`, `kick`, `reset_credit`, `config_sharing`, `cli_update`, `mcp_sign_in`, `owned_accounts`, `interactions`, `message_images`, `slash_commands`, `mcp_inventory`, `native_app` or `marketplace_format`) | The request needs something the agent's provider does not offer: `start_account_login` for a provider without `capabilities.login_flow` (`sign_in`), a quota kick for one with no kick command (`kick`; a background action, so it is logged rather than sent), `use_reset_credit` for one without `capabilities.reset_credits` (`reset_credit`), and `set_account_sharing` turning sharing on for an account of one without `capabilities.config_sharing` (`config_sharing`), `update_agent_cli` for one that knows no way to update its CLI (`cli_update`), `sign_in_account_mcp_server` or `sign_out_account_mcp_server` for one whose provider has no command for it (`mcp_sign_in`), `create_account`, `update_account` with a `config_dir` (and an import of an account) for one without `capabilities.owned_accounts` (`owned_accounts`), `answer_interaction` for one that declares neither kind of `capabilities.interactions` or has no way to press an answer (`interactions`), `send_message` with image segments, `save_pasted_image` or `create_pasted_image_upload` for one without `capabilities.message_images` (`message_images`), `send_command` for one without `capabilities.slash_commands` (`slash_commands`), `read_account_mcp_inventory` for one without `capabilities.mcp_inventory` (`mcp_inventory`), and `open_session_in_app` for one without `capabilities.native_app_scheme` (`native_app`), and `add_extension_marketplace` with the `format` of one that defines no marketplace format (`marketplace_format`, see `ProviderInfo.marketplace_format`). Nothing was recorded or run |
| `provider.grok.home_not_initialized` | `path` | A Grok Build account's directory exists but Grok has never been run against it, so it carries no login and no session history for the per-session home to link. A launch on it starts bare against that directory (`launch_enhancements_unavailable`, this code its reason); `switch_session_account` to it is refused |
| `provider.grok.sandbox_unsupported` | `source`, `profile` | A Grok Build launch would run under Grok's sandbox, which the per-session home cannot support (the sandbox lets Grok write only to its home, the working directory and temp directories, with links resolved, and the home's `sessions/` and `auth.json` are links back into the source home), so the launch starts bare against the account's own home (`launch_enhancements_unavailable`, this code its reason), the per-session home never built. `profile` is the non-`off` profile and `source` what sets it: `GROK_SANDBOX` in the launch environment, or the file (the system directory's `requirements.toml`, a resumed session's `summary.json`, the home's `config.toml`, the system directory's `managed_config.toml`) it is read from. macOS managed preferences are not read |
| `unknown_account` | `account` | No account has this id, or the account belongs to another agent than the field naming it (a console's or project's per-agent reference, `open_session`'s `account`) |
| `account_name_taken` | `agent`, `name` | A requested account name collides with an existing one of the same agent (trimmed, case-insensitive) — including the default account's own name, the word `Default` or the custom name the user gave it (`set_default_account_name` is refused for an owned account's name by the same code); `name` is the name of the account it collides with |
| `login_already_running` | `agent` | `start_account_login` for an account that has a login running |
| `agent_cli_update_unsupported` | `agent` | `update_agent_cli` for an agent whose CLI was installed in a way the daemon does not recognise (`install_method` `unknown`), or whose recognised install's tool (`npm`, `brew`) is not on the shell's `PATH`: no command is known to update it. Nothing was run |
| `agent_cli_update_running` | `agent` | `update_agent_cli` for an agent whose CLI is being updated already. Nothing was run |
| `daemon_update_unavailable` | none | `check_daemon_update`, `update_daemon` or `restart_daemon` to a daemon that does not update itself: its build lacks the `self-update` feature, it follows the desktop application (`--parent-pid`), or its host is not Linux on x86-64 or ARM64. `snapshot.daemon_update` is null then. Nothing was done |
| `daemon_update_running` | none | `update_daemon` while this daemon downloads an update, or while `octoboardd update` holds the update lock; `restart_daemon` while this daemon downloads one. Nothing was started |
| `daemon_update_installed` | none | `update_daemon` once an update has replaced the executable (`phase` `installed`): the daemon has to restart first. Nothing was started |
| `daemon_update_nothing_to_install` | none | `update_daemon` when the last check found no newer release, or none was made. Nothing was started |
| `daemon_update_not_writable` | `path` | `update_daemon` for a daemon whose user may not replace its executable at `path` (the directory is not writable by them): `status.manual` says so, and the user upgrades by hand with the install script. Nothing was downloaded |
| `reset_credit_in_progress` | `agent` | `use_reset_credit` for an account a use of a credit is already running on |
| `reset_credit_not_signed_in` | `agent`, `account` (the account's name) | The provider refused `use_reset_credit` for want of a sign-in; the quota is read again |
| `reset_credit_timed_out` | `agent` | The provider did not answer `use_reset_credit` within 60 seconds; the credit may have been used all the same, and the quota is read again |
| `reset_credit_failed` | `agent`, `detail` | The provider's CLI could not be run, ended without answering, refused the request or answered with something that could not be read; `detail` is what it said, and the quota is read again |
| `process_count_timed_out` | — | `list_all_processes` waited about ten seconds for a count another request was computing, and no counts had been noted to answer with; the next request asks again |
| `session_skills_timed_out` | — | A `list_session_skills` scan did not finish within about five seconds, or an earlier one for the session is still stuck: one of the directories it reads (the session's working directory, its account's, a plugin's) did not answer. Nothing is listed; the next request scans again |
| `process_shares_agent_console` | `pid`, `name` | `keep_processes`, or `archive_session` or `open_session_in_app` with `keep_process_ids`, named a tree whose process `pid` (named `name`, empty when unknown) is attached to its agent's own console, which ends it with the session whatever keeps it (`ProcessTree.unkeepable_reason` `agent_console`). Nothing was kept, and the archive or open did not go ahead |
| `process_in_agent_command_group` | `pid`, `name` | `keep_processes`, or `archive_session` or `open_session_in_app` with `keep_process_ids`, named a tree whose process `pid` (named `name`, empty when unknown) is in the process group of a shell command its agent still runs, which the agent ends as it exits, so the process ends with the session whatever keeps it (`ProcessTree.unkeepable_reason` `agent_command_group`). Nothing was kept, and the archive or open did not go ahead |
| `provider.codex.login_busy` | — | `start_account_login` for a Codex account while a Codex login runs for any account: Codex's browser flow holds one fixed local port |
| `login_not_running` | `agent` | `cancel_account_login` or `answer_account_login_question` for an account with no login running |
| `login_question_not_open` | `agent` | `answer_account_login_question` for a login that is not waiting on the question it names: it was answered already, or the login has moved on |
| `mcp_server_auth_busy` | `agent`, `server` | `sign_in_account_mcp_server` for a server of the account that is being signed out of, or `sign_out_account_mcp_server` for one being signed in to. Nothing was run |
| `mcp_sign_in_not_running` | `agent`, `server` | `cancel_account_mcp_sign_in` for a server of the account that is not being signed in to |
| `config_dir_taken` | `agent`, `name` | A requested account config directory, once normalised, equals that of another account of the same agent (symlinks not followed; case folded on macOS) — including the default account's directory; `name` is the name of the account using it |
| `agent_not_installed` | `agent` | `add_agent`'s agent has been determined unavailable (its binary does not resolve on the login shell's `PATH`), or `update_agent_cli`'s agent's binary does not resolve there |
| `agent_already_added` | `agent` | `add_agent`'s agent is on `Settings.added_agents` already |
| `agent_availability_pending` | `agent` | `add_agent` was asked before which agents are installed is determined. Once `agent_availability_updated` has landed it is no longer refused for this reason; a run whose snapshot failed refuses until the next start |
| `account_order_invalid` | — | `reorder_accounts` did not name every owned account of the agent and its default exactly once; the account list may have changed since the client read it |
| `agent_order_invalid` | — | `reorder_agents` named agents that are not exactly the added ones, each once |
| `added_agents_undecided` | — | `reorder_agents` or `remove_agent` was asked while the list is undecided (availability not determined); no longer refused for this reason once it is, and a run whose snapshot failed refuses until the next start |
| `configuration_not_recognised` | — | The `format` of a configuration document is absent or is not `octoboard-configuration` |
| `configuration_version_unsupported` | `version`, `oldest`, `supported` | A configuration document's `version` is not one this daemon reads, which are `oldest` to `supported` (an older one is upgraded as it is read) |
| `configuration_unreadable` | `detail` | A configuration document is not a JSON object, has a `version` that is not a whole number, or cannot be read as a document of its version |
| `import_resolution_invalid` | `console`, `project` or `agent`, `account` | A resolution of `import_configuration` names a project the document does not have, resolves one twice, or chooses a `directory` that is neither an absolute path nor starts with `~/`; `console` and `project` are the indexes it gave. An account resolution (`account_resolutions`) that names an account the document lacks, resolves one twice, gives both or neither of `directory` and `leave_out`, or gives a `directory` that is neither an absolute path nor starts with `~/` is refused the same way, with `agent` (its display name, such as `Claude Code`) and `account` (the index it gave) in place of the two |
| `import_settings_missing` | `section` | `import_configuration` listed in `apply_settings` a section that the document does not carry |
| `import_accounts_missing` | — | `import_configuration` asked for the document's accounts (`apply_accounts`) and it carries none |
| `import_agent_missing` | `agent` | `import_configuration` asked (`apply_agents`) for the accounts' part of an agent and the document carries nothing for it |
| `export_empty` | — | `export_configuration` selected nothing: `consoles` is `none` and neither the settings nor the accounts are included |
| `import_choice_unavailable` | `choice` | Reported on a project of `configuration_imported`, not as a reply: the choice made for it cannot be used because the document gives it nothing to use for it (a path that is not absolute, a remote URL that may not be cloned, or none) |
| `icon_not_an_image` | `console_name?` | A console's icon is not a `data:image/` URL. `console_name` names the console when the refusal is of an imported configuration (`import_configuration`), which may carry several |
| `icon_too_large` | `limit_kib`, `console_name?` | A console's icon is longer than the limit, 256 KiB. `console_name` as for `icon_not_an_image` |
| `session_already_running` | `session` | The session is running already, or is not interrupted or archived |
| `session_already_starting` | `session` | The session is being started already |
| `session_already_on_account` | `session` | `switch_session_account` named the account the session is on |
| `session_archived` | `session` | `switch_session_account`, `set_session_model`, `handoff_session`, `set_session_locked` with `locked: true` or a bind (`bind_session`, the MCP tool `bind_to_session`) for an archived session; reopening one is `resume_session`'s job |
| `session_child_active` | `session`, `child` | No longer raised: `handoff_session` for a session that owns a session which can still send it something (the first such child was named). Kept for what an older daemon sends |
| `native_app_unavailable` | `detail` | `open_session_in_app` for an agent whose desktop application is not installed, a session with no conversation yet, a conversation id the agent would not take, or a launch that failed |
| `session_working` | `session` | `open_session_in_app` for a session at work (in the middle of a turn, waiting for the user, showing its background agents, running work in the background or still starting); `handoff_session` for a session in the middle of a turn, waiting for the user (a usage-limit dialog is not a wait), showing its background agents or still starting (work in the background does not refuse it); `transfer_branches` and `transfer_processes` for a `from` that is another session and is working, starting or waiting for the user |
| `handoff_to_same_agent` | `session`, `agent` | `handoff_session` to the agent the session already runs on; moving to another account of it is `switch_session_account` |
| `handoff_move_failed` | `receiving_session`, `reason`, `reason_code`, and the failure's own params | `handoff_session` started the new session `receiving_session`, which stays running, but moving the original's place to it (the binding, the owned sessions, the pinned mark) failed, so the work may be only partly moved; the fields are as in `handoff_archive_failed` |
| `handoff_archive_failed` | `receiving_session`, `reason`, `reason_code`, and the failure's own params | `handoff_session` moved the work to the new session `receiving_session`, which stays running, but archiving the original failed; `reason` is the daemon's English account of the failure and `reason_code` the `code` of the `error` the archive failed with (`session_locked`, `store_write_failed`, … or `internal_error`), whose params come alongside as in `launch_failed`, so a client words the cause from its own text for that code; the failure's own `session` (a `session_locked` naming the original, say) is kept as it is, and a failure param with the same name as `receiving_session`, `reason` or `reason_code` is overridden by it |
| `conversation_not_found` | `agent`, `path` | `switch_session_account` found no conversation record of the session in the directory of the account it is on (`path`) |
| `conversation_unresumable` | `agent`, `session` | `resume_session`, the request or the tool, found that the agent no longer has the conversation record of the session, so the launch could only fail: Claude Code's `<id>.jsonl`, or a Codex rollout, is gone from the session's own account. Raised only with a witness: a record of a running launch under the version of the agent's CLI now installed for the session's account was recognised since the daemon started, so the record's absence is known to mean something (see `resume_session`). Nothing is relaunched and every session keeps its status and `ended_at`. A record that cannot be proven absent (no witness, an unresolved default account, an account directory that cannot be read or has no records directory, a linked records directory, a Grok Build session folder missing locally) launches as before; one looked for whole and not found only for want of a witness is told as `conversation_record_not_found`. Not raised for an archived parent, which is relaunched into a fresh conversation, nor for a session with no conversation (`has_conversation` false) |
| `provider.codex.unarchive_failed` | `detail` | Resuming a Codex session whose rollout is in the account's `archived_sessions/` first runs `codex unarchive` there, and that failed; `detail` is its own message. The session is left as it was |
| `provider.codex.native_program_missing` | — | The Codex binary is a package manager's shim (Windows only: npm's, pnpm's or Yarn's `codex.cmd`, `.bat` or `.ps1`, or Bun's or Volta's shim) whose package ships no native `codex.exe` the machine runs (its own architecture's first; ARM64 also runs an x64 one, emulated), or a script shim whose package is in none of those managers' layouts; the shim's launcher script is never run in its place. A session launch starts Codex bare, through the shim (`launch_enhancements_unavailable`, this code its reason); the commands Octoboard runs for an account (its sign-in, quota and model reads) are refused with it |
| `provider.antigravity.launch_directory_flag_not_taken` | `version` | The Antigravity CLI does not take the flag that names a launch's directory, through which Octoboard gives a session its hooks and tools; `version` is the version measured to take it. The reason a session started bare (`launch_enhancements_unavailable`), never a refusal |
| `provider.antigravity.user_config_unusable` | `path` | A file of the user's that a launch of Octoboard's carries into its own directory (their hooks, MCP servers or global rule) is there and cannot be used, and carrying on without it would drop what they set there. The reason a session started bare, the CLI reading the file itself |
| `provider.antigravity.earlier_layout_not_migrated` | — | The user's Antigravity configuration is still in the layout of an earlier version of the CLI and the CLI has not yet moved it, which it does on a run of its own. The reason a session started bare, its CLI migrating as it starts, and the reason its models are not listed |
| `provider.antigravity.earlier_layout_file_in_both_places` | `path`, `earlier_path` | The same, and one of the two files is in both places, so the CLI's own migration replaces the one in the configuration directory (`path`) with the earlier layout's (`earlier_path`), keeping no copy. The reason a session started bare, whose CLI makes that run as a plain terminal's would, and the reason its models are not listed |
| `provider.qwen.system_settings_unusable` | `path` | Qwen Code's system settings file is there and cannot be read as settings, and a launch of Octoboard's without it would drop what an administrator set there. The reason a session started bare, Qwen Code reading the file itself |
| `provider.opencode.migration_required` | — | OpenCode 2 has yet to migrate its own configuration or credentials from the first generation, and Octoboard runs none of its commands before it does. The reason a session started bare, OpenCode migrating as it starts |
| `conversation_to_resume_not_found` | `agent`, `path`, `id` | No longer raised: an `open_session` whose `resume_agent_session_id` has no conversation record in the directory of the account the session will use (`path`) opens and is told `conversation_record_not_found` instead. Kept for what an older daemon sends |
| `resume_id_invalid` | `id` | `open_session`'s `resume_agent_session_id` is not a UUID |
| `resume_for_console_session` | — | `open_session` was given a `resume_agent_session_id` without a `project_id` |
| `conversation_in_session` | `id`, `session` | `open_session`'s `resume_agent_session_id` is already the agent's id of a session of the same project, named by its id in `session` |
| `conversation_outside_project` | `id`, `session` | `open_session`'s `resume_agent_session_id` is already the agent's id of a session outside the project: of another project, or a console session; `session` is the id of that holder |
| `relocation_failed` | `path`, `stage`, `cause`, `detail`, `kept_in?` | Moving the conversation into the target account's directory (`path`) did not complete. `stage` says where: `copy` (the items could not be built or put in place; nothing of the target changed), `thread_record` (the conversation was copied, but the target's Codex thread database could not be updated) or `kept_staging` (the copy failed and an older item could not be put back: it is kept in `kept_in` until the daemon next starts or the session is next switched into that account). `cause` says why in a word a client can word a remedy for: `permission_denied` (not allowed to read or write a file or directory, or a read-only volume), `busy` (a file in use, or a database locked for longer than the 5 seconds waited), `no_space` (the volume or a quota is full), `config_unreadable` (the target's `config.toml` cannot be read or is not valid TOML), `sqlite_home` (where the target's thread database is cannot be told: a relative `CODEX_SQLITE_HOME`, or a `sqlite_home` starting with `~` with no `HOME` in the launch environment), `symlink` (a record to copy holds a symbolic link, which is never copied), `not_restored` (`kept_staging`: an older item could not be put back) or `other`. `detail` is the system's own text of the cause alone |
| `default_account_not_shareable` | `account?`, `name?` | `set_account_sharing` for the default account (no params), or turning sharing on for an account whose directory resolves to the default account's (`account`, `name`); nothing was recorded |
| `sharing_unavailable_on_host` | — | `set_account_sharing` turning sharing on, on a host that cannot make the file links it needs (`snapshot.host.file_links` is false); nothing was recorded. Turning sharing off is not refused |
| `account_sharing_failed` | `account`, `name`, `cause`, `items`, `detail` | An account's change of sharing did not complete — answering `set_account_sharing`, or refusing a `delete_account`, or an `update_account` pointing it at another directory, that turned sharing off first. Nothing was rolled back: the account stays `share_default_config_incomplete` until the user asks again for the recorded value or for the opposite one. `items` is a JSON array of `{item, left, cause, detail}`, encoded as a string: each entry of the account's directory that was not brought in line, what it was left as (`unchanged`, `backed_up` — renamed to its backup with nothing linked in its place, `partly_moved` — some of its conversation history in the default directory and the rest in the account's, `linked`, `absent`), why in a word a client can explain in plain language (`cause`, always sent), and why in the system's own text (`detail`); empty when the operation could not start at all (`detail` says why). A `cause` is `permission_denied` (not allowed to change a file or directory, or a read-only volume), `busy` (a file in use by another process, or a database locked by one), `not_found` (a file or directory gone), `no_space` (the volume or a quota full, or a file too large), `conflict` (something in the way or not what it has to be: an entry already there, a link leading elsewhere, a directory where a file is expected or the other way round), `default_moved` (the agent's default directory is no longer the one the links lead into or sharing was started into: turn sharing off, then on again, to share the new one) or `other`. The `cause` param says the same of the change as a whole: the cause its entries share (`other` when they differ), or why it could not start when there are none. An entry about a conversation that turning sharing off could not take back names the agent's id of it as `item` and adds `sessions`, the ids of the sessions recording it; `unchanged` there means it is still in the default directory |
| `account_still_sharing` | `account`, `name` | `delete_account`, or `update_account` pointing it at another directory, for an account that shares the default configuration, or whose last change of it is incomplete, while sessions of it work under its directory (as `account_sharing`'s `in_use` counts them), one of its idle sessions turned working before turning sharing off ended it, or it is being signed in (its login, or a sign-in to or sign-out of one of its MCP servers is running); its sharing has to be turned off first. Nothing was stopped or changed |
| `account_in_use` | `account`, `name`, `sessions`, `signing_in` | `set_account_sharing` while `sessions` (a count) of the account's sessions work under its directory, as `account_sharing`'s `in_use` counts them, or one of its idle sessions turned working before the change ended it, or while it is being signed in (its login, or a sign-in to or sign-out of one of its MCP servers is running; `signing_in`, `true` or `false`). Nothing was stopped or recorded |
| `sharing_session_did_not_stop` | `account`, `name`, `session` | A `set_account_sharing`, or a `delete_account` or `update_account` repointing the account, ended one of the account's idle sessions (`session`) and still did not see it gone after a generous wait: the change did not start and nothing was recorded; the sessions it ended are resumed, and `session` is told as `sharing_resume_failed` unless it ends meanwhile |
| `account_sharing_in_progress` | `account`, `name` | A change of the account's sharing is running: refusing `open_session` for it, a launch or resume of one of its sessions, `switch_session_account` from or to it (normally before the session's process is ended; when the change locked the target just after the switch's last check, the relaunch is refused instead and the session is left `interrupted` on its source account, with nothing lost), a handoff from it, a second `set_account_sharing` for it, and `delete_account` or `update_account` repointing it |
| `account_being_removed` | `account`, `name` | A `delete_account` with `trash_directory` is running for the account, so `start_account_login`, `sign_in_account_mcp_server` and `sign_out_account_mcp_server` for it are refused: a sign-in or sign-out would write into the directory after it was ended and before it moves. Nothing was started; once the removal ends the account is gone, or kept and can be signed in again |
| `session_did_not_stop` | `session`, `cause?` | `switch_session_account` or `open_session_in_app` ended the session's process and still did not see it gone after a generous wait; a switch copied and recorded nothing, an open did not ask the application and left the session archived (with `cause` `open_in_app`), and the process may still be running |
| `switch_did_not_come_up` | `session` | The relaunched process ended within moments, so the switch is reported as failed and the session stays on its previous account |
| `model_change_did_not_stop` | `session` | `set_session_model` ended the session's process to restart it and still did not see it gone after a generous wait; nothing was recorded, and the process may still be running |
| `model_change_did_not_come_up` | `session` | The process `set_session_model` relaunched ended within moments, so the change is reported as failed and the session is left `interrupted` with the model and effort it had |
| `session_not_deletable` | `session` | Only an archived session, or one never used, can be deleted, and not while it is starting |
| `session_not_running` | `session` | A message or a go-ahead for a session with no running process; an `interrupt_session` for one that is archived or interrupted, has no process, or is still being launched or not yet past its startup screens; a `list_processes` for a session with no process |
| `console_session_never_bound` | `session` | `release_session` or a bind (`bind_session`, `bind_to_session`) for a console session, which is always independent |
| `session_already_bound` | `session` | A bind (`bind_session`, `bind_to_session`) of a session that already has a parent |
| `owner_cannot_own` | `session`, `owner` | A bind to a parent that is the session itself, is not running, cannot have sessions of its own, is in another console or project, or is a project session while the session has sessions of its own; or one that stopped being able to own the session while the binding was being made. Nothing was changed |
| `session_not_bound` | `session` | `release_session` for a session that is not bound to any parent |
| `session_not_bound_to_owner` | `session`, `owner` | `release_session` by a parent (the MCP tool) for a session bound to another parent |
| `session_binding_changed` | `session` | `release_session` found the session's binding changed between checking it and writing the release; nothing was released |
| `session_changing` | `session` | A change of the session's parent (`bind_session`, `bind_to_session`, `transfer_session`, `release_session`) is refused because the session itself is being started, resumed, handed off, switched to another account, having its branches transferred or having its parent changed; nothing was changed |
| `session_owner_changing` | `session`, `owner` | A change of the session's parent is refused because the parent it gains or loses the session for is being started, resumed, handed off, switched to another account or having its parent changed; nothing was changed |
| `session_waiting_for_user` | `session` | The session waits at a prompt only the user can answer, so a message is refused; an `interrupt_session` is refused for the same, and while a `request_session` call of the session's own holds its hand up. Also the code for a `dormant` session, whose user is in its background-agents view: an owner's `set_session_model` and an `interrupt_session` are refused with it, under a message that names the view |
| `session_trust_pending` | `session` | The session's agent is showing, or may still show, its folder-trust confirmation, which the message's trailing Enter would answer, so a message is refused; an `interrupt_session` is refused while the confirmation is up |
| `session_busy` | `session` | An `interrupt_session` for a session that is being switched to another account, handed off, having its branches transferred, given another parent, or restarted for a change of its account's sharing; nothing was sent |
| `queued_messages_lost` | `fragment?` | A message queued for a session could not be written in full. Without `fragment`, it and what was behind it were dropped, the session's input box may hold part of the message, and the next message written into the session is run together with it. With `fragment: "held"`, the message was written while a draft was stashed and only it was dropped: the session holds Octoboard's later writes as the `typing_blocked` notice describes, and messages queued behind it, or sent meanwhile, wait and are written in order once the hold ends, or each, once the hold and its own wait have run out (about a minute at most), into the input box together with what it holds (`message_sent_with_draft`) |
| `message_acceptance_unconfirmed` | `agent` | A message for a session went into its agent's own queue (a Codex session with a private app server), and the queue did not confirm taking it: the connection was lost after the request went out, or the start of the queued message could not be confirmed. The message may already be queued or running, and it is not sent again, through the queue or the terminal; the caller is to check the conversation rather than send it again. A `report` answered with it still counts as the session's report for its turn. As the notice of the same code; `agent` names the agent |
| `message_not_delivered` | `agent`, `detail` | A message written into a session whose provider confirms writes by its reported prompt, and declares that an empty input box after an unconfirmed write means the message went elsewhere, while its agent was at its prompt, was not reported sent, and the session's input box then read empty off a whole frame: the message went elsewhere (into a dialog the screen reader did not recognise, say) and may be lost. It was not delivered and is not written again, and nothing holds the messages queued behind it; the caller may send it again. As the notice of the same code, in words of its own for the sender; `agent` names the agent and `detail` is the message's text |
| `message_refused` | `agent`, `detail` | A message for a session was refused outright by its agent's own queue (a Codex session with a private app server, once its conversation is known): Codex took nothing of it, so it is not sent, through the queue or the terminal, and the messages queued after it go on. `detail` is Codex's reason. As the notice of the same code; `agent` names the agent |
| `message_not_written` | `agent`, `detail` | A message with images or a slash command queued for the session could not be written as it was sent, through no fault of the agent's: its images are gone, or a command could only have gone beside text the input box holds and that could not be cleared. It was not sent; `detail` is the English reason. The session is also sent a `session_notice` of the same code |
| `page_not_current` | — | A form can be submitted only from its session's newest page |
| `page_already_submitted` | — | The page's form was already submitted: a page takes one submission, whichever window sent it, and the mark stays unless the delivery certainly failed (see `submit_page`) |
| `unknown_memory` | `memory` | The memory has no entry whose id is `memory` (never one deleted: an id is not given again) |
| `invalid_memory_summary` | `limit` | An entry's summary is blank, longer than `limit` characters after trimming, or more than one line |
| `memory_content_empty` | — | An entry's content is blank |
| `memory_content_too_long` | `limit`, `bytes` | An entry's content is longer than `limit` bytes of UTF-8; it has `bytes` |
| `memory_changed` | `memory`, `summary` | An update of the entry whose id is `memory`, summarized as `summary` as it now stands, named a version of the entry other than its current one: a session or another window saved it since. Nothing was saved; the client shows the entry as it now stands |
| `memory_full` | `limit` | The memory holds `limit` entries already, as many as it may |
| `memory_place_in_use` | `project` | Deleting a place's memory was asked (`delete_orphaned_memory`, or `delete_project` with `delete_memory`) while a project, `project`, other than the one being removed is at the place and still reads it. Nothing was changed |
| `unknown_extension` | `extension` | The extension library has no package whose id is `extension` |
| `extension_not_recognised` | `path` | The folder or archive to import holds neither a `plugin.json` manifest nor a `SKILL.md` |
| `extension_manifest_invalid` | `manifest`, `field?` | The package's manifest (`manifest`, its path below the package) cannot be read, or its `field` (`name` or `version`) is not 1 to 64 ASCII letters, digits, `.`, `_` and `-` (a version also `+`) starting with a letter or digit (a name also not one Windows reserves for a device) |
| `extension_archive_unreadable` | `path` | The file to import is no zip archive that can be read |
| `extension_package_unsafe` | `entry` | An entry of the package to import would land outside it, or is neither a file, a directory nor a link to a file inside the package; nothing was imported |
| `extension_too_large` | `limit`, `entries` | The package to import holds more than `limit` bytes or more than `entries` files and directories, unpacked |
| `extension_name_taken` | `name` | The library holds a package of the same origin (and, for a marketplace's package, of the same marketplace) named `name` (without regard to case); it is not overwritten |
| `extension_rules_changed` | `extension` | A replacement of the package's rules named a `base_revision` they are no longer at: they were replaced since; nothing was changed |
| `extension_built_in` | `name` | The package `name` is built into Octoboard and cannot be deleted; turning it off stops it reaching sessions instead |
| `extension_file_not_found` | `path` | The package has no regular file at `path` |
| `unknown_extension_marketplace` | `marketplace` | No plugin marketplace whose id is `marketplace` is recorded |
| `extension_marketplace_not_recognised` | `source` | The marketplace's source is no absolute folder, git URL or GitHub `owner/repo`, or holds no catalogue of the format asked for (of either format, where none was asked for) |
| `extension_marketplace_manifest_invalid` | `manifest` | The marketplace's catalogue (`manifest`, its path below the marketplace) cannot be read, has no `plugins` list, or its `name` breaks the rules of a package's name |
| `extension_marketplace_name_taken` | `name` | A plugin marketplace named `name` (without regard to case) is recorded already |
| `extension_marketplace_fetch_failed` | `source`, `detail` | `git` could not clone the repository `source` (a marketplace's or a plugin's) or check out the commit asked for; `detail` is its message |
| `unknown_marketplace_plugin` | `marketplace`, `plugin` | The marketplace's catalogue offers no plugin named `plugin` (without regard to case) |
| `marketplace_plugin_source_unsupported` | `plugin`, `kind` | The plugin's source is of a kind Octoboard does not install: `kind` is the catalogue's word (`npm`, `pip`, …), or `path`, `local`, `url`, `github` or `git-subdir` for one written so that it leads out of the marketplace or names no git repository |
| `extension_not_updatable` | `extension` | The package was not installed from a marketplace that is still recorded, so it has no version to be updated to |
| `trust_directory_too_broad` | `path` | The directory is the filesystem root, the home directory or one containing it |
| `trust_path_not_absolute` | `path` | The project's path is not absolute |
| `trust_home_unknown` | — | The home directory cannot be determined |
| `trust_directory_unreachable` | `path` | The project at `path`, or the folder above it, did not respond in time, so that folder could not be checked against the home directory |
| `trust_not_waiting` | — | The trust confirmation is no longer waiting for an answer |
| `interaction_not_waiting` | `session` | The prompt an `answer_interaction` names is no longer up: answered already, in the conversation view or by another client, replaced by another prompt, or gone with the session's process; or something was typed into the session's terminal since it was published, which leaves the prompt to the person typing. Nothing was pressed after that was seen |
| `interaction_answer_failed` | `agent`, `detail` | Octoboard could not press the answer to the session's prompt: the screen was not as the next key needed, a key did not take, or the conversation view could not be written. Keys may have been pressed before it stopped; the prompt is left for the conversation view, and every client is also sent a `session_notice` of the same code. `detail` is the English reason, shown as it is |
| `command_not_recognised` | `agent`, `command`, `offered` | A `send_command` whose command the agent would not run as written: its slash-command completion offered `offered` (a command with its slash, without arguments) in its place, which the Enter would have run. The daemon tried to clear the command from the input box and did not send it; where its clearing keys were refused or did not show, the command may be left in the box |
| `command_not_found` | `agent`, `command` | A `send_command` whose command the agent has none of: its list said so (OpenCode's `No matching items`), so the Enter would have sent it to the model as a prompt. The daemon tried to clear the command from the input box and did not send it; where its clearing keys were refused or did not show, the command may be left in the box. A client that predates the code shows the daemon's English message |
| `write_conflict` | `fields`, `versions` | A write based on versions (`base_versions`, or an import's `settings_versions`) names a field another write has changed since, so nothing of it was applied. `fields` is the paths whose versions differ, comma-separated, and `versions` a JSON object (as text) of their current versions; the client shows the current values and asks again |
| `trust_answer_failed` | `agent`, `reason`, `reason_code`, `detail?` | Octoboard accepted the go-ahead but could not press the agent's trust confirmation; the user answers it in the conversation view. See the reason codes below |
| `trust_not_carried_over` | `agent`, `path`, `reason`, `reason_code`, `detail?` | The confirmation of a provider that records trust per session (`capabilities.per_session_trust`; Grok Build's) was pressed, but no trust entry for the folder reached the user's own store at `path`; `reason_code` says why (see the carry codes below). Nothing was written there and no permission was recorded, so the agent asks again on its next launch |
| `console_session_trust_not_asked` | — | A go-ahead for a console session's trust confirmation, which Octoboard presses without asking |
| `session_request_not_waiting` | `session` | An answer to a `session_request` whose session is no longer waiting for it (withdrawn, timed out, or its process ended before it could be carried out), so its request was not carried out |
| `session_request_answered` | — | The request has already been answered, from this client or another, or is unknown; nothing changed |
| `binary_not_found` | `binary`, and on a launch's fallback environment `cause`, `reason`, `reason_code` and the snapshot failure's own params | The agent's binary (or `git`) is not on the shell's `PATH`. When a launch ran on a fallback environment because the login shell's could not be read, it nests that failure (`reason`, `reason_code`) and names the fallback as `cause` (`earlier_capture` or `daemon`, as `shell_environment_unavailable`) |
| `shell_environment_timeout` | `shell`, `command`, `timeout` | The login shell did not finish printing its environment in time. Not a reason a session launch fails: a launch falls back to an earlier capture or the daemon's own environment (`shell_environment_unavailable`); it is nested as the cause of a `binary_not_found` on such a launch, and refuses the requests that need the real environment |
| `agent_not_available` | `agent` | `open_session`'s resolved agent has been determined unavailable (its binary does not resolve on the login shell's `PATH`); never raised while that determination is still pending. The console session's own `open_session` tool is refused the same way, as a tool error carrying this same text |
| `agent_not_added` | `agent` | `open_session`'s resolved agent is not on the added agents list (never raised while the list is undecided); the message points to Settings → Agent accounts. `handoff_session` and the console session's `open_session` and `request_session` tools are refused the same way, and so is `update_agent_cli` for an agent not on the list |
| `account_disabled` | `agent`, `account` | The account a session would open on, be handed off to, or be switched to is turned off (`set_account_disabled`); `account` is its name. Raised for every origin, the user's own request included, wherever `open_session` is refused for an agent or account (`handoff_session`, the console session's `open_session` and `request_session` tools) and for `switch_session_account`, and checked before the quota. Sessions already on the account, and resuming, restarting or reopening one, are never refused for this |
| `account_quota_exhausted` | `agent`, `account`, `window`, `window_kind`, `window_minutes?`, `model_weekly?`, `resets_at?` | The account a session would be switched to, or a handoff's receiving session would open on, has its plan quota used up, going by the reading the daemon already holds: a session, weekly or credit-period window at 100% or more whose reset time has not passed or is unknown. `account` is the account's name, `window` its English name, the same for every agent (`5-hour`, `Weekly`, `Monthly`, `Credits`, or a window's own label when it carries one), `window_kind` its kind (`session`, `weekly` or `credit_period`), `window_minutes` the window's length when known, `model_weekly` `true` when the same reading also has a model's own weekly window (absent otherwise), and `resets_at` the time it resets in milliseconds since the epoch, when known; with several windows used up, the one that resets last. A client words the window from `window_kind`, `window_minutes` and `model_weekly` as the agent's own interface names it (Claude Code's session window "session", Codex's "5h", Claude Code's weekly window "weekly for all models" beside a model's own, or a credit pool's native name from `quota_windows.credit_period`), and from `window` alone when they are absent; the `message` names it the same way in English. A model's own window (`weekly_model`, `session_model`, `monthly_model`) never counts, and an account with no reading, or one taken under another directory, is never refused. Raised for every origin, the user's own request included, for `switch_session_account` and `handoff_session` only: any other new session (`open_session`, the console session's `open_session` and `request_session` tools) is not refused for it and opens on the account, which then stops on its usage limit |
| `account_not_signed_in` | `agent`, `agent_id` (the provider's id), `account`, `config_dir` (the account's configuration directory, the default account's as the daemon resolves it; absent when that is not known yet) | The account a session would open on, be handed off to, or be switched to is not logged in, going by the reading the daemon already holds (a quota reading, or for a provider that declares no quota window its sign-in reading): its last reading says `quota_not_signed_in` or `quota_config_dir_missing`. `account` is its name. A reading that failed for another reason (a network error, a timeout) never refuses, nor does an account not read yet. Raised wherever `account_disabled` is, except for the user's own `open_session` from a client, which opens the session and raises `account_sign_in_unconfirmed` on it instead; an agent's `open_session` tool, an approved session request, a scheduled run, a handoff's receiving session and `switch_session_account` are refused, and automatic account selection skips such an account. Sessions already on the account, and resuming, restarting or reopening one, are never refused for this |
| `daemon_shutting_down` | none | The daemon has begun to shut down, so no session is launched, resumed, switched or handed off, no claim on one is granted and no update of an agent's CLI (`update_agent_cli`), no download of the daemon's own (`update_daemon`) is started, no change of an account's sharing (`set_account_sharing`) is recorded or begun (one already recorded is waited for), and `restart_daemon` is refused while a stop, restart or handover is under way. Nothing started is left running in an ordinary stop: a launch past its claim is ended as it is registered. In a planned stop, from its start, nothing that would change or end a terminal or remove what one works in is done either: archiving or deleting sessions (an owner's archive tool, and a `done` report that would archive its session, which is refused whole), removing a project or a console, a restart for an account, model or sharing change, a handoff, `stop_processes`, an interrupt, a trust answer, creating or closing a shell terminal. An operation admitted before the planned stop is waited for up to 5 seconds, and a later irreversible step of one still running after that is refused with this code. Once the queued messages are saved for the next daemon, no message is accepted either. Typing into a handed-over terminal is dropped and told with this code as a broadcast `error` with no request id and no params, once per terminal connection (a paste cut part-way is `terminal_input_lost` instead). The request may be made again once the daemon is back |
| `holders_in_service` | none | `planned_stop` or `restart_daemon` was asked of a daemon that leaves its next start to a service manager, while a process holder it started runs inside the systemd unit the daemon itself runs in, having no unit of its own: the daemon's exit would stop the service and end that holder with every session and shell terminal it runs. Nothing is stopped; the ordinary stop (`shutdown`) is not refused, and stopping or restarting the unit with `systemctl` on the server ends those sessions anyway. See "`POST /planned-stop`" |
| `agent_update_running` | none | `restart_daemon` was asked for while an update of an agent's CLI (`update_agent_cli`) runs, which the restart would cut off mid-install, possibly leaving that CLI broken. Nothing is restarted; the request may be made again once the update has ended (`agent_cli_status_updated`) |
| `invalid_path` | `path` | A browse path is not a canonical wire path relative to the project (see "Wire paths"), has a component the host cannot name (on Windows, `a\b`, `a:b`, `NUL`, `name.`), or is too long for the operating system |
| `source_unavailable` | `path`, `cause`, `detail` | The directory a browse request is scoped to — the project's own, or its place in another worktree — does not exist, is not a directory, or (in another worktree) is reached through a symbolic link; `path` is that directory's absolute path. `cause` says which, for a client to word its remedy by: `missing`, `not_a_directory`, `link`, or `other` for any other failure to read it, which only `detail` names; a client treats a cause it does not know as `other` |
| `file_not_found` | `path`, `root?` | Nothing is at the path in that source: no file on disk (a link leading nowhere or round in a loop included), no entry in the index or the commit; for `open_path_link` and `reveal_path_link`, nothing is at the path as given (or a file is where a folder on the way should be) as `probe_path_links` reads it, and `root` says where the path is spelled: `project` (inside the project's directory or one of its worktrees, even where that lies under a temp root, or a relative path), `temporary` (inside a temp root, outside the project) or `host` (anywhere else on the daemon's host) |
| `permission_denied` | `path`, `detail` | The operating system refused to read the path or a directory on the way to it. `path` is absolute when the directory a request is scoped to cannot be read, and otherwise the request's own |
| `outside_scope` | `path` | The path, with its symbolic links followed, leads outside the project's directory (or the worktree), and is not read. Path links never raise it: they may lead anywhere on the host |
| `path_link_refused` | `path`, `cause`, `detail?` (only with `unreadable`) | `open_path_link` will not open `path` (as given) from a link, or `reveal_path_link` will not show it or `read_path_link` read it, or `open_project_path` will not open a project file, with the cause `launchable`, though it is not gone. `cause` is `ambiguous` (a relative path found in more than one of the project's roots), `launchable` (a file the system would run, as `viewer_only` says, which `open_path_link` refuses, or on macOS a package folder; a launchable folder is refused by every request that resolves a path link, `reveal_path_link` and `read_path_link` included), `not_private` (in a temp root, but not solely the daemon user's or writable by group or others; for `open_path_link`, a file of a project kept there too), `not_a_file_or_folder` (a socket, a device or the like), `unreadable` (an I/O failure looking at it other than a denied read, with `detail` holding the system's text), `unanswered` (the host did not answer the look in time, or an earlier look of the same place is still stuck; no `detail`) or `other` (a path that cannot be looked up: empty, containing NUL, `~` and a separator with no known home, a relative path with no project root to look from, or a network or device path, as written or by a link on the way). A client treats a `cause` it does not know as `other`. A read the system denied is `permission_denied` instead |
| `unsupported_file_type` | `path`, `file_type` | The path is not a regular file: `file_type` is `directory`, `file` (listing a file), `symlink` and `submodule` (in the index or a commit), `unmerged` (an index entry with conflicting stages, read from the index or as a change), `fifo`, `socket`, `device` or `other`. A FIFO, socket or device is never opened |
| `source_changed` | `path` | What was being read changed while it was read — the file, the directory being listed, or a change's index entry or file on disk while its patch was made — or a side whose version is no longer the one a body request named, or a symbolic link appeared on its resolved path; nothing that was read is returned |
| `limit_exceeded` | `limit`, `max`, `size?` | A browse budget was reached: `limit` is `file_bytes` (`size` the file's size, when known), `git_output`, `reply_bytes`, `pending_requests`, `patch_bytes` or `probed_paths` (more than 64 paths in one `probe_path_links`), for a pasted image upload `image_uploads` or `image_upload_bytes`, for an attachment upload `attachment_uploads` or `attachment_upload_bytes`, for a session's composer queue `queued_messages`, and for a part of either `upload_part_bytes`; `max` is the budget. See "Browse budgets", "Uploading a pasted image in parts" and "Attaching a file" |
| `restore_not_on_branch` | — | Restoring changes was refused because HEAD is detached |
| `no_commits_to_restore` | — | Restoring changes was refused because the branch has no commit yet |
| `git_operation_in_progress` | — | Finish or abort the merge, rebase, cherry-pick, revert or bisect before restoring changes |
| `git_restore_failed` | `detail` | Git could not inspect or restore the project's tracked changes; `detail` is Git's message or the invocation failure |
| `session_branches_not_removed` | `count`, `items` | Broadcast as an `error` with no `id` after a client's `archive_session`, `delete_session`, `delete_archived_sessions` or `delete_project` with `trash_directory`, once the removal that follows it has run: `items` is a JSON list with one `{kind, name, branch, state, uncommitted, detail, cause}` per branch or worktree that was to go and is still there, as `archive_session` says which: `name` is its path or branch name as text, `state` a `SessionBranchItem` state saying why, `uncommitted` whether a worktree has uncommitted changes, `detail` the reason given for a `failed` one, and `cause` the `SessionBranchItem` `cause` of a `failed` one, null otherwise. The archive or deletion stands. `message` carries the same in English |
| `project_branches_not_determined` | `name`, `detail`, `reason`, `reason_code`, the failure's own params | Broadcast as an `error` with no `id` after a `delete_project` with `trash_directory`, when what goes along with the folder could not be determined before it went: the worktrees outside the folder were left, and the branches too where the repository outlives the folder (where it held the repository, the branches went with it). The removal stands. `name` is the removed project's name, as it is no longer on record; `detail` is the reason as text. The failure is also nested as `launch_failed` nests one: its code as `reason_code`, its message as `reason`, and its own params beside them, so a client words it itself; `binary_not_found` with `binary` `git` when the user's `git` could not be found (see "Git environment"), `internal_error` for a failure with no code |
| `not_a_git_repository` | `project` | An index, branch or commit read, or a `worktree`, for a project that is in no Git repository |
| `git_unavailable` | `detail` | The project's directory is inside a Git repository that `git` cannot read; `detail` is its message |
| `worktree_unavailable` | `worktree` | The worktree id names no worktree of the project's repository any more: removed, or its path now holds something else |
| `invalid_branch_name` | `branch` | Not a valid local branch name (a revision expression such as `main~1` or `@{-1}` is not one) |
| `unknown_branch` | `branch` | No local branch has that name |
| `invalid_commit` | `commit` | Not a full, lower-case hexadecimal object id |
| `unknown_commit` | `commit` | No commit has that id in the repository |
| `no_merge_base` | `left`, `right` | A `compare_project_branches` of two branches whose histories share no commit, so there is no point they forked at to compare from |
| `no_merge_base_shallow` | `left`, `right` | The same in a shallow clone (`git rev-parse --is-shallow-repository` says so), where the history that would show a common commit may be missing; a client words it as an incomplete history rather than unrelated branches |
| `invalid_change` | — | A `read_project_change` whose `change` names no side its group can read: both sides absent, an `out_of_scope` side outside the staged group, or an untracked change with an old side; a `read_project_change_bodies` or `read_project_comparison_change_bodies` whose change has no patch to expand: an untracked one, or one with a side outside the project |
| `clean_filtered` | `path`, `filter` | A body asked of a side read from the worktree whose path has a clean filter in effect — a `filter` attribute naming a driver that configures a `clean` or a `process` command, as Git LFS does for every path it tracks. `git` made the patch from what that filter produces, so the file's own bytes are not the lines the patch left out, and `filter` is the driver's name. Only a worktree side can be filtered this way: a blob holds the filtered content already |
| `git_failed` | `detail` | `git` failed on a browse read, or did not finish within its deadline; `detail` is its message |
| `terminal_unavailable` | `detail` | The system terminal could not be opened at a project's directory; `detail` says why |
| `terminal_input_lost` | `session?`, `shell_terminal?`, `detail?` | A terminal's connection ended before input someone may have typed was fully written into it, so what is in the session's or shell's input line may be partial; `session` or `shell_terminal` is that terminal's id; `detail` is the failed write's own message, absent when none failed. Broadcast to every client, with no request `id` |
| `directory_unavailable` | `detail` | The system file manager could not open a project's directory, or show a path for `reveal_path_link`; `detail` says why |
| `not_on_a_branch` | — | A push or a pull was asked for while `HEAD` is detached. Nothing was pushed or pulled |
| `no_commits_to_push` | — | A push was asked for on a branch that has no commit yet. Nothing was pushed |
| `no_push_remote` | — | A branch with no upstream, and neither `origin` nor exactly one remote to send it to. Nothing was pushed |
| `upstream_not_a_remote` | — | The branch's upstream does not name a remote of this repository. Nothing was pushed |
| `push_in_progress` | — | The project already has a push in flight. Nothing was pushed by this request |
| `git_switch_failed` | `detail` | Git could not switch to the requested existing local branch. Invalid canonical wire names and invalid or missing local references fail before switching; otherwise `detail` is Git's own message, the launch failure or timeout |
| `git_push_failed` | `detail` | `git push` failed, or the branch name cannot be placed in a refspec. `detail` is `git`'s own message when it ran. A name that is empty, starts with `-`, or contains `:`, NUL or a newline never runs `git`, and `detail` is then exactly `the branch name cannot be used in a refspec.` |
| `no_upstream_to_pull` | — | A pull was asked for on a branch that has no upstream, or whose upstream branch no longer exists (deleted and pruned, or never fetched). Nothing was pulled |
| `git_pull_failed` | `detail` | A pull failed: the fetch of a check run for it did, a local read of the branch did, `git` refused the fast-forward (local changes it would overwrite, say) or the merge for a reason other than conflicts (no committer identity, a hook, a merge already in progress), the check that answers it was abandoned or had not ended in ten minutes, or the project's claim for a `merge` request was not free in ten minutes. `detail` is `git`'s own message when it ran; when the merge's abort also failed, it carries both messages |
| `pull_merge_conflict` | `detail` | A pull that merged the upstream met conflicts, so the merge was aborted and the working tree is as it was before the request. `detail` is the conflicted paths, one per line |
| `request_superseded` | — | A browse request was given up because a newer one took its slot; also a `read_reply_part` for a reply a newer request in its slot released |
| `reply_part_unavailable` | `reply` | A `read_reply_part` named a reply this connection does not hold: its last part was sent, it expired, or it was never this connection's. The client asks for the whole read again |
| `upload_parts_mismatch` | `expected_offset`, `size` | A `write_pasted_image_part` or `write_attachment_part` that does not start at `expected_offset`, the bytes received so far, or runs past the upload's `size`; or a `save_pasted_image` or `save_attachment` whose upload's parts end short of its `size`. The upload is discarded |
| `upload_unavailable` | `upload` | An upload request named an upload this connection does not hold: never created on it, already saved or deleted, discarded after a refusal, or expired, or an upload of the other family (an image's handle given to an attachment request, or the reverse); or a `save_pasted_image` or `save_attachment` for another session than the upload's. The client uploads again |
| `invalid_search_pattern` | `cause`, `offset?`, `detail` | A content search's query, read as a regular expression, does not compile. `cause` is why: `unclosed_group` (a `(` never closed), `unopened_group` (a `)` never opened), `unclosed_class` (a `[` never closed), `invalid_repetition` (nothing to repeat, or a `{}` count that is not one), `invalid_escape` (an escape that is not one, or names no class), `unsupported` (a look-around or a backreference), `line_break` (a `\n` to match, which a line never holds) or `other`. `offset` is the UTF-16 offset into the query of where it fails (of a group's or a class's opening for an unclosed one), absent where that is not known (always for `line_break`). `detail` is the matcher's own English explanation, for diagnosis only: a client words the refusal from `cause` and `offset` |
| `invalid_file_mask` | `glob`, `cause`, `detail` | A content search's file mask holds a glob that does not compile. `cause` is why: `unclosed_class` (a `[` never closed), `unclosed_alternation` (a `{` never closed, as one split by the comma that separates globs is), `unopened_alternation` (a `}` never opened), `invalid_range` (a range in `[...]` running backwards) or `other`. `detail` is the explanation in English, for diagnosis only |

`session_notice` codes:

| `code` | `params` | Meaning |
|---|---|---|
| `launch_failed` | `title`, `reason`, `reason_code`, and the failure's own params | The agent of a session opened with `open_session` could not be launched after the reply, so the session is gone again (if it could not be deleted it is left `interrupted`, and the notice is still sent); `title` is its title and `reason` the daemon's English account of why. `reason_code` is the `code` of the `error` the launch failed with (`binary_not_found`, `directory_unreachable`, … or `internal_error`), and that error's params (`binary`, `path`, …) come alongside, so a client words the reason from its own text for that code and shows `reason` for a code it does not know. An error that itself nests a failure (`binary_not_found` on a launch's fallback environment) keeps that failure's `reason` and `reason_code` as `inner_reason` and `inner_reason_code`, beside its own params, while its own `reason` and `reason_code` become the outer ones; this holds for every notice and error that nests a failure this way. A login shell whose environment cannot be read (`shell_environment_timeout` and its like) is no reason a launch fails: the launch runs on a fallback environment and tells so (`shell_environment_unavailable`), and fails only if the agent's binary is then not found |
| `provider.claude.workspace_untrusted` | — | Claude Code is not yet trusted with the session's directory, so the project's own `allow` rules are ignored until its trust prompt is answered |
| `provider.opencode.version_unmeasured` | `version` | The OpenCode CLI's version has a major and minor Octoboard has not been measured against: the session launched as usual, and some Octoboard features may be unavailable for it. A standing notice, never withdrawn |
| `provider.grok.leader_not_overridden` | — | A Grok Build launch left out `--no-leader`, which its release refused as it started, so where the user's configuration turns leader mode on, a stop cuts off a running turn without Grok's own shutdown. Standing for the launch; never withdrawn |
| `provider.codex.hooks_left_out` | — | Codex exited as it started with Octoboard's additions and was started again without its hooks and its private app server, the version-sensitive part of the launch, since the exit named no setting Codex refused. The session's status follows what its terminal reports, and its prompts can be answered only there. Standing for the launch; never withdrawn |
| `provider.codex.setting_left_out` | `key` | Codex exited as it started, refusing the value Octoboard set for the configuration key `key`, and was started again without that override. Standing for the launch; never withdrawn |
| `provider.codex.permissions_left_out` | `key` | Codex exited as it started, refusing one of the permission keys Octoboard sets for the session's permission approval (`key` is the one it named), and was started again without any of the three, so Codex's own configuration decides what it may do. Standing for the launch; never withdrawn |
| `provider.antigravity.launch_setting_not_taken` | `setting` | The Antigravity CLI exited as it started, refusing the setting `setting` that Octoboard gives a launch with `--settings`, and was started again without it, so the session runs without what it gives. Standing for the launch; never withdrawn |
| `provider.codex.messages_held` | — | Messages for a Codex session whose private app server takes them into Codex's own queue have waited about half a minute for Codex to take them: the session has no conversation yet, its conversation could not be loaded again, or the server could not be reached, did not answer or answered that it is overloaded. Once the conversation is known they are not written into the terminal, which may be showing another task. The notice is withdrawn (`session_notice_withdrawn`) when the wait ends: a held message goes in, the terminal takes it, Codex refuses it or does not confirm taking it, or the server stops |
| `queued_message_discarded` | `detail` | A message of the session's composer queue was dropped as the session was archived: `detail` hands its content back, its text in order, each image and file as its path where it stands (an image's set apart by a space from text it would touch). One notice per message |
| `queued_messages_dropped` | — | Octoboard dropped what it had queued for the session; its input line may hold part of a message, which the next message written into it is run together with. Not sent for a message written while a draft was stashed, which `typing_blocked` reports instead, and which drops nothing queued behind it |
| `handoff_messages_dropped` | — | A message held back during a `handoff_session`, or forwarded to the session that took the original's place, could not be delivered and was dropped: the session it was queued for has no process to receive it, or the forward failed. `session` is that session (the original, or the new one). A queue dropped while held back or with no process to receive it was never part-written into a terminal, so this notice says nothing of an input line; a forward that fails because it was written only in part raises nothing more than what the drain raised: `queued_messages_dropped`, or `typing_blocked` for a message written while a draft was stashed |
| `sharing_messages_dropped` | — | A message held back for a session while a change of its account's sharing restarted it was dropped because the session was not relaunched (so it has no process to receive it). `session` is that session. It was never part-written into a terminal, so this notice says nothing of an input line; a session whose relaunch failed is told by `sharing_resume_failed` instead |
| `trust_answer_failed` | `agent`, `reason`, `reason_code?`, `detail?` | Octoboard could not press the agent's trust confirmation, so the user answers it in the conversation view; `agent` names the agent, `reason` is the daemon's English account of why and `reason_code`, when the failure has one, names it (the `error` of the same code carries the same params) |
| `trust_not_carried_over` | `agent`, `path`, `reason`, `reason_code`, `detail?` | As the `error` of the same code: the trust entry a provider recorded per session (Grok Build's) did not reach the user's own store, after Octoboard's press or after the person answered the agent's confirmation in the conversation view (an answer that writes no entry, a decline, is not reported) |
| `interaction_answer_failed` | `agent`, `detail` | As the `error` of the same code: Octoboard could not press the answer to the session's prompt, so the user answers it in the conversation view |
| `message_not_sent` | `agent`, `submit_retry` | A message Octoboard wrote into the session while its agent was at its prompt was not reported sent within a few seconds, so its submit key is retried once after a three-second grace period, without repeating the payload, and never where the Enter could send the user's text with it: not at all once keys have been typed into the session since the message (the message then holds later messages until a prompt is reported sent, for 30 seconds at most, after which the next goes into the input box with it: `message_sent_with_draft`), and not while the input box shows anything beside the message, reads empty where its provider declares that an empty box means the message went elsewhere (`message_not_delivered`), or cannot be read off a whole frame (the retry waits, for 30 seconds after the mark at most). A retry that ends so sends this notice again without `submit_retry`. Later messages wait until a prompt is reported sent or that retry has been attempted; modal and trust confirmations remain held for the user. Checked for Claude Code only, and only for a message written while the session is idle; `agent` names the agent and `submit_retry: "once"` identifies the bounded submit-key retry. Also sent, without `submit_retry`, for a message the write itself left in the input box where the host hands a paste over as keys and the agent takes an Enter in the same burst as a line break, as Codex on Windows does: the submit key is written only once the agent's input box shows the whole message and has settled, and a second time only if the first became a line break, so the message stays in the box either with its key held back (the agent never caught up with it in time) or with its key pressed and not taken. No retry follows, and later messages wait until a prompt is reported sent, for 30 seconds at most, as above. Either way, a prompt the agent reports sent after the message withdraws the notice (`session_notice_withdrawn`). |
| `message_not_delivered` | `agent`, `detail` | A message Octoboard wrote into the session while its agent was at its prompt was not reported sent, and the input box then read empty off a whole frame: the message went elsewhere (into a dialog the screen reader did not recognise, say) and may be lost. It is not written again, no submit key is retried (an Enter would act on whatever took the message), and later messages are not held for it. Checked only where the provider confirms writes by the prompt its agent reports and declares that an empty box then means the message went elsewhere (none of the released agents does). The sender waiting on the write is answered with the error of the same code; a sender already answered (the message was queued and written later, or written by another drain) is told in a note of Octoboard's own. A report of the prompt within 10 minutes after withdraws this notice (`session_notice_withdrawn` with its `detail`) and tells the sender it ran after all. `detail` is the message's text, for the user to copy and send again. `agent` names the agent |
| `message_acceptance_unconfirmed` | `agent` | The session's agent did not confirm that its own message queue accepted a message Octoboard wrote into the session. The message may already be queued and is not sent again; later messages are held for at most three seconds or until another prompt is sent, so the user checks the conversation before retrying; `agent` names the agent |
| `message_refused` | `agent`, `detail` | The session's agent refused a message Octoboard wrote into its own queue outright (a Codex session with a private app server): it was not sent, by any route, and later messages go on. `detail` is the agent's reason; `agent` names the agent. A sender waiting on the message is answered with the `error` of the same code |
| `command_not_recognised` | `agent`, `command`, `offered` | As the `error` of the same code, for a slash command queued for the session that the agent would have run as `offered` instead of `command`: it was not sent, and the daemon tried to clear it from the input box. Sent for every such refusal, including one a waiting sender is also answered |
| `command_not_found` | `agent`, `command` | As the `error` of the same code, for a slash command queued for the session that the agent has none of: it was not sent, and the daemon tried to clear it from the input box. Sent for every such refusal, including one a waiting sender is also answered. A client that predates the code shows the daemon's English message |
| `message_not_written` | `agent`, `detail` | A message Octoboard queued for the session (one with images, or a slash command) could not be written as it was sent, through no fault of the agent's: its images are gone, or a command could only have gone beside text the input box holds and that could not be cleared. It was not sent, later messages go on, and `detail` is the English reason. Sent for every such refusal, including one a waiting sender is also answered with the `error` of the same code |
| `message_discarded_by_dialog` | `agent` | A message Octoboard wrote into the session was thrown away by a dialog its agent raised as the message went in, such as Claude Code's "Resume this conversation?" at a launch, "Resume from summary", or a notice that waits for Enter; checked only for a message written while the session is idle, as for `message_not_sent`. Nothing of it is in the input box: it is back at the front of the session's queue and is written again once the dialog has been answered. `agent` names the agent |
| `message_diverted_by_view` | `agent` | A message Octoboard wrote into the session reached a view of its agent's background agents (Claude Code's view of a subagent, or its agents view) rather than the conversation: it went to the subagent, or started another background session, so it is not written again and the session has not read it. The user is to check the session. `agent` names the agent |
| `submit_retry_failed` | `agent`, `detail` | A message Octoboard wrote into the session was complete, but the agent did not confirm sending it, and the one retry of its submit key (see `message_not_sent`) could not be written. The retry is not attempted again and the message is not written again; the input box may still hold it. `agent` names the agent and `detail` is the failed write's English text |
| `account_switched_automatically` | `agent`, `from`, `account`, `session`, `from_id?`, `account_id?` | The daemon switched the session to another account of its agent by itself, because its turn stopped on the usage limit of the account it ran on and `auto_switch_on_usage_limit` is on. `agent` is the agent's label, `from` the display name of the account it was on and `account` the display name of the account it is on now (a default account's display name is the one the user gave it, else `Default`; the account's id, or `Default` for the default account, stands in for a name the daemon could not read); `session` is the id of the switched session, which a client names in its message, and `from_id` and `account_id` are the ids of those two accounts, each left out for the agent's default account, which has none |
| `account_switch_automatically_failed` | `agent`, `from`, `account`, `session`, `from_id?`, `account_id?`, `reason`, `reason_code`, and the failure's own params | The daemon tried to switch the session to another account by itself (as for `account_switched_automatically`), the switch failed after the session's process had been ended, and bringing the session back up on the account it had failed too, so it is left `interrupted` there, to be resumed by the user. Nothing was left to retry: it is sent only when both failed. `agent`, `from`, `account`, `session` and the ids are as in `account_switched_automatically`, `account` being the account it was to be switched to; `reason` is the daemon's English account of why the session could not be brought back up and `reason_code` the `code` of the `error` that failed with, whose params arrive beside these as in `launch_failed`; a failure param with the same name as one of these is overridden by it, `from_id` and `account_id` included: they are left out, not taken from the failure, when the account is the default one |
| `account_sharing_repair_failed` | `account`, `name`, `cause`, `items` | Before the session launched, some of its sharing account's links could not be repaired (`cause` and `items` as in the `error` `account_sharing_failed`, `items` empty when the directory could not be checked at all, or the default directory has moved, a `default_moved`); the session launched all the same |
| `sharing_resume_failed` | `account`, `name`, `detail`, `still_running` | The session was idle, so a change of its account's sharing ended its process, and it was not resumed afterwards. With `still_running` `false`, resuming it failed (`detail` says why): it is left `interrupted`, to be resumed by hand. With `still_running` `true`, its process was never seen to end (the change did not start, answered `sharing_session_did_not_stop`): it may still be running, and was not relaunched. Either way the change's own outcome is unaffected |
| `unshared_state_database` | `account`, `name`, `path` | The session's sharing account holds a thread registry database (`path`) that the shared configuration does not cover — for Codex, a `state_<n>.sqlite` of a newer schema generation — so that account's threads are kept apart from the other accounts' from then on |
| `draft_save_unconfirmed` | `agent` | Before writing a message, Octoboard stashed the draft in the session's input box with the agent's own stash key, and the agent did not confirm the stash within the three-second protection window. Nothing of the message was written with the draft: within the message's draft grace period it stays queued until the input box reads empty, and past it the input box is cleared first (`draft_discarded`). The stash key is not pressed again for the message, nor for any later one until the agent reports a prompt sent. `agent` names the agent |
| `draft_discarded` | `agent`, `detail`, `cleared?` | Past a message's draft grace period, with no native stash to take the draft (none on the agent, one the user already holds, or any stash left unsettled — a save or restore the agent did not confirm, or a protection window run out — until the agent reports a prompt sent), Octoboard cleared the draft from the session's input box so that the message would not be sent together with it: one Ctrl-U at a time, each seen on the screen, and the message written only once the box is seen empty. Sent whenever a press removed something, or showed late but left the box empty; `cleared: "part"` says the box did not empty, so the message was not written and waits. Not sent for a clear that left text when the message then goes in as the box stands at the end of its wait (`message_sent_with_draft` carries the draft instead), unless that write is refused; sent as a whole clear when the box that write finds turns out empty after the clear's presses. A press that did not show sends nothing, and no further press goes in until the box changes, a prompt is reported, the agent ends a turn or 30 seconds have passed. The message Octoboard wrote last, left in the box with nothing typed since, is never cleared, unless the agent gave it back at a cancel (`message_cleared_after_cancel`). Where the box cannot be cleared, the message goes in with what it holds after 30 seconds (`message_sent_with_draft`). `detail` is the draft's text as the screen showed it before the first press, its rows joined by line feeds; a long paste the agent shows collapsed (Claude Code's `[Pasted text #1 +24 lines]`, Codex's `[Pasted Content 2400 chars]`) is only that placeholder. `agent` names the agent |
| `message_cleared_after_cancel` | `agent`, `detail`, `cleared?` | A message Octoboard wrote into the session while a turn ran, which the agent held for the end of the turn and put back in its input box, unsent, when the turn was cancelled, was cleared from the box, out of the way of the next message as a draft past its grace is cleared (`draft_discarded`) or by `interrupt_session` right after its key, and could not be written again, so it was not carried out. Such a message is cleared only for an agent whose provider declares that a cancel gives held messages back, where the box begins with messages Octoboard wrote while the turn ran (the one it wrote last alone, or several in the order written), however much was typed since (a cancel typed in the terminal is a key); text that follows them, set off by whitespace, is the user's and is told as a draft (`draft_discarded`), while the messages are not; a box that holds anything else is cleared and told as a draft whole. Ordinarily nothing is sent for it: the message is put back at the front of the session's queue, as it was written, and written again right after the message it was cleared for, whoever sent it, and a later clear of what a partial clear left of it sends nothing either. The same holds where `interrupt_session` cleared it right after its key: it is put back held, written by nothing until another message is taken for the session, right after which it is written, so the interrupt leaves the agent stopped; a held message is carried over a planned stop, a handoff and a restart of the session's process with the queue, as a plain queued message from then on, and is dropped with the queue when the session's process ends. This notice is sent, in place of `draft_discarded` and never beside it, only where the message cannot be written again: it has been written again twice already, it was more than text (images, a slash command), the queue did not write it or has written sixteen later messages into the session since, or the daemon is stopping and has saved its queues; nor where `interrupt_session` cleared a box that showed only the placeholder of a long paste, which may stand for the message or for the interrupted prompt (`detail` is then the message's own text). `cleared: "part"` says the box did not empty: the next message waits, or, where its wait on the box is over, goes in with what is left (`message_sent_with_draft`). `detail` is the message's text as the screen showed it before the first press, its rows joined by line feeds. `agent` names the agent |
| `message_given_back_unsent` | `agent`, `detail` | A message the session's own server or extension channel had taken for the agent (so it never was in the input box, and nothing was cleared), which the agent then gave back unsent, as one does that held it for a turn that was cancelled, could not be written again, so it was not carried out. Ordinarily nothing is sent for a message given back: it is put back on the session's queue held, written by nothing until another message is taken for the session, right after which it is written. This notice is sent only where it cannot be written again: it has been written again twice already, it was more than text, or the daemon is stopping and has saved its queues. `detail` is the message's text as Octoboard wrote it, for the user to copy and send again. `agent` names the agent |
| `message_dropped_at_cancel` | `agent`, `detail` | A message Octoboard wrote into the session's terminal while a turn ran, which the agent held for the turn and dropped when the turn was cancelled, putting nothing back in its input box (so nothing was given back and nothing was cleared), could not be written again, so it was not carried out. Sent only for an agent whose provider declares that a cancel drops the messages it holds, when the agent reports a turn cancelled. Ordinarily nothing is sent for a message dropped so: it is put back on the session's queue held, written by nothing until another message is taken for the session, right after which it is written, and taken off the queue again if the agent then reports sending it after all. This notice is sent only where it cannot be written again: it has been written again twice already, it was more than text, the queue did not write it, or the daemon is stopping and has saved its queues. A message already told as cleared (`message_cleared_after_cancel`) is not told again here. For an agent one of whose cancel keys gives the messages back and another drops them, the notice cannot tell which key it was: where it was the one that gave them back, what the input box shows of them is then cleared as messages already queued again, and only text the user typed after them is told as a draft (`draft_discarded`). The cancel is acted on however the agent reports it: by a hook, by its status reports where its status comes from them, or by the reported cancel its provider declares its status reports carry beside its hooks. `detail` is the message's text as Octoboard wrote it, for the user to copy and send again. `agent` names the agent |
| `message_maybe_dropped_at_cancel` | `agent`, `detail` | A message Octoboard wrote into the session's terminal while a turn ran may not have been carried out: the agent reported the turn cancelled, its provider declares that a cancel drops the messages it holds, and the launch is without the reports that tell a message the turn took from one the cancel dropped (its provider answers so for that launch, as for a Qwen Code launch whose hooks the user switched off). It is not written again, since one the turn took would run twice. Sent once for each message written during the turn, in the order written, at the first cancel reported for it. `detail` is the message's text as Octoboard wrote it, for the user to check against the conversation and send again if the session did not act on it. `agent` names the agent |
| `message_not_taken` | `agent`, `detail` | A message Octoboard wrote into the session's terminal while a turn ran was not sent: the agent's writes are confirmed only by its report of each prompt it sends, and it reported none for this message by the end of the turn and a grace of 10 seconds after it (an agent may take a message written as a turn ends as a turn of its own once idle, which reports it then). It is not written again: it may still be in the input box. Sent once for each such message, in the order written, and at once, without waiting out the grace, when the session's process ends or its terminal is handed to the next daemon. A slash command or a message of images alone, for which no prompt is reported, is never told so. The session that sent it, where one did, is told the same in a note of Octoboard's own, one for all of its messages. A report of the prompt within 10 minutes after the notice withdraws it (`session_notice_withdrawn` with its `detail`) and tells the sender it ran after all. `detail` is the message's text as Octoboard wrote it, for the user to copy and send again. `agent` names the agent |
| `message_sent_with_draft` | `agent`, `detail?`, `held?` | Past a message's draft grace period, text in the session's input box that no stash or clearing key could take held the message for 30 seconds from its first attempt that found such text (no clearing key for the agent, a clearing press not seen, a clear that left text, a box shown only off frames still being drawn, or unreadable while no key typed into it can have brought in text Octoboard cannot know, or a box holding only the message Octoboard wrote last), so the message was written into the box as it stood, followed by its Enter, and so sent together with that text; if the Enter did not take, the unsent check reports the message (`message_not_sent`). A hold on the input that does not end (a message partly written while the draft was stashed, typing retained during a stash) keeps each message out until it has lasted 30 seconds and the message, past its own grace, has waited 30 seconds more; its time starts again with each message that goes in past it, and a fragment's hold ends once a prompt holding that message is reported. A key sequence never completed no longer keeps out such a write 30 seconds after its last byte. A box seen empty off a whole frame ends a message's wait, and takes the message with no notice of this kind; where a clear in the same attempt emptied it, `draft_discarded` hands that draft back. Never while a dialog, a trust confirmation or a wait for the user is up, a typed key is incomplete, or less than half a second after a key that may not be drawn yet. `detail` is the text the box showed just before the write, its rows joined by line feeds, absent where it showed none or could not be read; `held: "message"`, with no `detail`, says that text was only the message Octoboard wrote last, left unsent, so the two went in as one prompt; `held: "message_and_draft"` says it was that message with text typed after it, which held later messages for 30 seconds after its submit key was no longer to be retried (see `message_not_sent`). The wait is each message's own, counted from its first attempt that found a draft however much the clears took out meanwhile; a clear that leaves text once it is over has the message go in within the same attempt, and `detail` is then the draft as read before that clear, with no `draft_discarded` for that clear unless the write is then refused. Never into a box that cannot be read after a key that may have brought in unknown text (`message_waits_on_input`). `agent` names the agent |
| `message_waits_on_input` | `agent` | Past a message's draft grace period, the session's input box cannot be read after keys that may have brought text into it (a prompt from history, a completion, a paste), so a list or another view may be hiding it and would take the message's keys: the message keeps waiting until the box can be read again or a prompt is reported, with no bound. Sent once a message, after it has waited 30 seconds, telling the user to close the view, or send or clear what the input box holds. `agent` names the agent |
| `draft_restore_unconfirmed` | `agent` | A message went in while the draft was stashed, but the agent did not confirm restoring the draft within the protection window. Keys typed meanwhile are released into the input as it stands, and the message is not sent again. `agent` names the agent |
| `typing_held` | `agent` | Keys typed into the session while a draft was stashed have not all been replayed yet: a dialog is up or the terminal is not taking them (also after the protection window ran out with the stash unsettled). They are replayed once it does, and new keys can answer the dialog meanwhile. `agent` names the agent |
| `typing_blocked` | `agent` | Only part of a message written while a draft was stashed reached the input. It is not sent again, and what the input holds is unknown (a paste left open, the message's text without its Enter, the draft perhaps still stashed). Keys typed into the session meanwhile are never replayed: the next key the user types, other than what an attached terminal sends by itself, drops them and goes straight in, as every key after it does. Octoboard's own writes into the session (messages, interrupt keys, trust answers) stay held until a prompt the agent reports sending after the user has typed into the session again (a message only for a bounded time: once the hold has lasted 30 seconds and the message, past its own grace, has waited 30 seconds more, it goes into the input box as it stands, with `message_sent_with_draft`, and the hold ends once a prompt holding that message is reported), other than one submitted before the message was written (a late hook of an earlier prompt, or one the agent sends again by itself, as a retry or from its own queue), or until the process ends; a prompt reported before the user types again does not end it. Messages queued behind the one written in part stay queued and are written in order once the hold ends, or as its bound allows, so no `queued_messages_dropped` notice is sent; a sender whose own message it was is answered `queued_messages_lost` with `fragment: "held"`. `agent` names the agent |
| `typing_lost` | `agent`, `bytes` | The session's process ended before the draft's restoration was confirmed, so the keys typed meanwhile (`bytes` of them) are not replayed into a resumed session. `agent` names the agent |
| `launch_enhancements_unavailable` | `agent`, `reason`, `reason_code`, and the failure's own params | The session's enhanced launch (the agent's CLI with Octoboard's additions) could not be prepared, so the CLI was started as it starts in a plain terminal. `reason` is the daemon's English account of the failure and `reason_code` the `code` of the failure, whose params come alongside as in `launch_failed`; a failure param with the same name as `agent`, `reason` or `reason_code` is overridden by it. The approval mode chosen in Octoboard is not applied to such a launch. Standing; never withdrawn |
| `launch_retried_plain` | `agent`, `detail` | The agent's CLI exited as it started, and the relaunch without Octoboard's additions stayed up; `detail` is what the CLI wrote, as plain text. The approval mode chosen in Octoboard is not applied. Standing; never withdrawn |
| `hooks_not_received` | `agent` | A hook of the agent was due and none came within the bound, so what depends on the agent's hooks is not in force. Standing; withdrawn when a hook arrives |
| `conversation_id_unknown` | `agent` | The launch has no conversation id and no hook will report one, so the conversation cannot be resumed by id. Standing; withdrawn when the id is learned |
| `conversation_record_not_found` | `agent` | A resume went ahead although the conversation's record was not found, which proves nothing about the conversation. Standing; never withdrawn |
| `account_sign_in_unconfirmed` | `agent`, `agent_id`, `account`, `config_dir?` | A session was opened on an account last read as signed out. `account` is the account's name, `agent_id` the agent's wire id, and `config_dir` the account's directory, the default account's as the daemon resolves it (absent when that is not known yet), as in `account_not_signed_in`. Raised only on a session the user opened with `open_session` from a client. Standing; withdrawn when a reading finds the account signed in (a sign-in reading that cannot tell does not) |
| `shell_environment_unavailable` | `detail`, `cause` | The launch ran on a fallback environment, since the login shell's could not be read; `detail` is the failure as text. `cause` is `earlier_capture` (the last capture of the login shell's environment, however old) or `daemon` (the daemon's own environment); a client words one it does not know as the code alone. Standing; never withdrawn |
| `session_git_hooks_unavailable` | `cause`, `version?` | A project session could not be given its git hook dispatchers. `cause` is `git_too_old` (`version` is the installed git's), `user_configuration` or `other`; a client words one it does not know as `other`. Standing; never withdrawn |

`reason_code` values of `trust_answer_failed`, which a client words in place of `reason` and shows `reason` for
one it does not know:

| `reason_code` | `detail` | Meaning |
|---|---|---|
| `screen_gone` | — | The trust confirmation is no longer in the conversation view (for Grok Build: its process has ended) |
| `cursor_not_at_start` | — | The cursor is not on the option it starts on (Claude Code's "No, exit", Codex's "1. Trust and continue"), or could not be found |
| `cursor_did_not_move` | — | Claude Code's cursor did not move to "Yes, I trust this folder" within 30 seconds of the Down, so Enter was not sent |
| `terminal_not_settled` | — | The conversation view did not settle within 30 seconds, so Enter was not sent |
| `cursor_moved_away` | — | The cursor is no longer on the option that trusts the folder, so Enter was not sent |
| `screen_not_dismissed` | — | The confirmation did not go away after the key was sent (for Claude Code and Codex: within 30 seconds of the Enter, the confirmation was not seen gone and the agent sent no hook; for Grok Build: it ran no hook within about 12 seconds of the key; a hook that comes later still has Grok's entry carried over, and a failure to carry it is then its own `trust_not_carried_over` notice) |
| `screen_redrawn` | — | The confirmation was drawn again after the key was sent |
| `input_touched` | — | Something else wrote into the conversation view meanwhile, so the keys were not sent |
| `terminal_write_failed` | the system's own message | Writing to the conversation view failed |

`reason_code` values of `trust_not_carried_over`, worded the same way:

| `reason_code` | `detail` | Meaning |
|---|---|---|
| `not_recorded` | — | No trust entry for the folder appeared in the session's copy of Grok's store within a few seconds of the hook that followed the answer |
| `store_locked` | — | The user's store stayed locked (its `.lock` file held) by another program |
| `store_unreadable` | — | The user's store could not be read as a trust store, or the entry could not be added without changing anything else in it, so it was left as it is |
| `store_io_failed` | the system's own message | Reading or writing the user's store failed |

### Records

```
Host    { id, name, kind: "local"|"ssh", ssh_config? }
Console { id, name, workdir, default_agent, project_session_agent?,   // null: project sessions follow default_agent
          accounts: { <provider id>: … },          // each an account id, null: the agent's default account
          launch: { <provider id>: … },            // each { model, effort, compatibility: { <setting id>: bool } }: null for an unset
                                                   // model or effort, compatibility only the switches held; what a
                                                    // console session of that agent is launched with
          project_session_launch: { <provider id>: … },   // the same shape: the fallback of a project's own
                                                          // unset values
          icon?, console_session_prompt?, created_at,
          versions }                               // see "Checked writes"
Account { id, agent, name, config_dir,
          share_default_config?, share_default_config_incomplete?, disabled?,
          versions }                               // in `Settings.accounts`; see "Checked writes"
Project { id, console_id, host_id, name, path, default_agent?, source, remote_url?,
          accounts: { <provider id>: … },          // each a ProjectAccount
          launch: { <provider id>: … },            // each { model, effort, compatibility }, as for a console
          trust_consent, pinned, tags: string[], description?,
          git_workflow: GitWorkflowOverride,
          versions }                               // see "Checked writes"
ProviderInfo { id,                                   // the provider id every per-agent key is spelled with
               label,                                // the product name ("Claude Code")
               short_name,                           // where the text around it already says which product is meant
               install_url,                          // where the user is sent to install the provider's CLI
               default_config_dir,                   // the default configuration directory, relative to the home
                                                     // directory (".claude")
               detection_markers: string[],          // the top-level names that point at the provider, its own then
                                                     // the generic ones it reads (["CLAUDE.md", ".claude"]); a generic
                                                     // name may appear under several providers
               capabilities: Capabilities,
               quota_windows: QuotaWindowNaming,
               model_display: ModelDisplay,
               native_memory: "absent"               // whether the agent keeps a memory of its own across sessions,
                 | "switchable" | "unswitchable",    // and whether one launch can turn it off; see `memory_enabled`
               settings: SettingDescriptor[],        // in the order a client lists them; see "Provider settings"
               marketplace_format: bool }            // the agent defines a plugin marketplace format, which
                                                     // `add_extension_marketplace` reads when its `format` is this
                                                     // provider's id; absent from a daemon that predates it
Capabilities { preallocates_session_id: bool,        // accepts an id for a new conversation, so Octoboard's session id can
                                                     // be the agent's; otherwise the agent's id becomes known from its
                                                     // first hook payload
               hook_script: bool,                    // runs its hooks through the per-session hook script, not an inline
                                                     // command
               status_line: bool,                    // shows a status line Octoboard can feed
               reset_credits: bool,                  // offers credits that reset its usage limits early
               per_session_trust: bool,              // keeps the trust its confirmation grants in a per-session home,
                                                     // from where Octoboard carries it to the user's own configuration
               config_sharing: bool,                 // its accounts can share the default account's configuration
               owned_accounts: bool,                 // its accounts beyond the default can each be given a directory of
                                                     // their own; false: the default account only, and the daemon
                                                     // refuses to add, import or point another
               login_flow: bool,                     // can sign an account in without a terminal
                                                     // (`start_account_login`); false: a login request is refused as
                                                     // `provider_unsupported` (`sign_in`) and the user signs in with
                                                     // the agent's own CLI
               mcp_inventory: bool,                  // can list an account's MCP servers and platform connectors
                                                     // (`read_account_mcp_inventory`); false: the request is refused
                                                     // as `provider_unsupported` (`mcp_inventory`)
               ends_command_groups_on_exit: bool,    // ends the process groups of the shell commands it still runs as it
                                                     // exits, so a process in one cannot be kept (`agent_command_group`)
               delivery: DeliveryQuirks,
               interactions: { permission: bool,     // its sessions publish and answer tool permission prompts
                               question: bool },     // ... and the questions of its own ask-the-user tool
                                                     // (`Session.interaction`, `answer_interaction`)
               message_images: bool,                 // takes an image file as an attached image: images attached to a
                                                     // message (`send_message`'s image segments) and the path of an image
                                                     // saved for its session (`save_pasted_image`,
                                                     // `create_pasted_image_upload`), which the window pastes or
                                                     // drops into the session's terminal; false: each of those
                                                     // requests is refused as `provider_unsupported`
                                                     // (`message_images`), and the window saves no image
               slash_commands: bool,                 // runs a slash command sent as one (`send_command`)
               skill_mention: SkillMention | null,  // how a message names one of the agent's skills, which
                                                     // `list_session_skills` lists; null: the agent has none
               extensions: ExtensionSupport }        // how it takes the extension library's packages a launch
                                                     // resolves for its session; absent from an older daemon of
                                                     // the generation, which gives sessions no package
SkillMention { prefix: string,                       // what goes before the skill's name: `/` or `$`
               anywhere: bool }                      // true: the prefix names a skill at the start of the message or
                                                     // after whitespace; false: only at the very start
ExtensionSupport { skills: ExtensionDelivery,        // skills, a skill package's or a plugin's
                   plugin_mcp_servers: ExtensionDelivery, // the MCP servers a plugin declares, merged into the
                                                     // MCP configuration the launch injects
                   plugins: ExtensionDelivery }      // a plugin as a whole, its hooks, agents and commands included
ExtensionDelivery = "native"                         // the agent takes it by a way in of its own, per launch
                  | "fallback"                       // through Octoboard's fallback: for skills, the skill index in
                                                     // the session's role description
                  | "unsupported"                    // the agent does not take it; its sessions go without
DeliveryQuirks { confirms_by_reported_prompt: bool,  // a write is confirmed only by the agent's report of the prompt it
                                                     // sent, and is marked unsent when no report comes
                 holds_report_for_completion_notice: bool,    // a report is held for the completion notice the agent
                                                              // sends after a turn
                 resume_instruction_as_launch_prompt: bool }  // an instruction for a resumed conversation goes as the
                                                              // launch prompt, which keeps the agent from showing a
                                                              // resume dialog that would swallow it
QuotaWindowNaming { kinds: ("session"|"weekly"|"weekly_model"|"credit_period"|"session_model"|"monthly_model")[],   // the kinds of window it reports;
                                                               // empty: Octoboard reads no plan quota for it
                    session_window: "session"|"five_hour",     // what its own interface calls the five-hour window
                    weekly_all_models: bool,                   // whether an account-wide weekly window beside a model's
                                                               // own is named "Weekly · all models"
                    credit_period?: "plan" }                   // a native credit pool name, when declared
ModelDisplay { family_version: bool,                 // whether an id `<prefix><family>-<major>-<minor>[-<patch>...][-<date>]`
                                                     // reads as "Family major.minor" (`claude-opus-5-5` as "Opus 5.5"), a
                                                     // bracketed suffix kept; any other id is shown as it is
               id_prefix: string|null,               // what such an id starts with, when only ids of one provider's
                                                     // spelling are read that way
               aliases: string[],                    // aliases shown capitalized (`opus` as "Opus")
               retired: string[] }                   // stored spellings that read as no model (a retired alias)
SettingDescriptor { id, kind: SettingKind, exported: bool, shown_to_agents: bool, compatibility_with: string|null }
SettingKind       { type: "choice", choices: { value, confirm: bool }[] } | { type: "switch", default: "on"|"off" }
GitWorkflowSettings { development: "in_place"|"branch"|"worktree", squash_before_delivery: bool, rebase_before_delivery: bool,
                      delivery: "ask"|"merge"|"pull_request", revert_gate: bool }
                      // both preparation flags apply before delivering finished work by merge, push or pull request,
                      // with squashing before rebasing, and never rewrite a pushed shared branch.
GitWorkflowOverride { development: "in_place"|"branch"|"worktree"|null, squash_before_delivery: bool|null, rebase_before_delivery: bool|null, delivery: "ask"|"merge"|"pull_request"|null,
                      revert_gate: bool|null }  // each item null: follows the application-wide value
Session { id, agent, agent_session_id?, console_id, project_id?, host_id,
          kind: "console"|"project", role: "coordinator"|"worker", origin: "console"|"user", title, terminal_title?, context?: SessionContext,
          observed_model?: string, observed_effort?: string, default_effort?: string,
          status: "starting"|"working"|"waiting_user"|"dormant"|"idle"|"interrupted"|"archived",
          background_tasks?: BackgroundTask[],   // only with status "idle", or "waiting_user" with at_usage_limit; absent when none
          paused?: true,              // only with status "idle": its last turn ended abnormally; absent otherwise
          switching_account?: true,   // while an account switch holds the session; absent otherwise
          at_usage_limit?: true,      // while the session is shown waiting_user only for a usage-limit dialog over an idle turn; absent otherwise
          prompt_on_launch?: true,    // while a launch that will hand the agent a prompt holds the session; absent otherwise
          screen_inexact?: true,      // while the first paint was rebuilt from a holder's raw tail after a restart; absent otherwise
          holder_link?: "pending",    // while the holder that runs its process cannot be linked to; absent otherwise
          standing_notices?: [ { code, params, message, at } ],   // the running launch's standing notices, in the
                                              // order raised; absent when there are none
          interaction?: PendingInteraction,   // only with status "waiting_user": the prompt the agent shows, as the
                                              // daemon recognised it, to answer with `answer_interaction`
          has_conversation, bound_to?, colour?: "<family>", ordinal?,
          account_id?, config_dir?, model?: string|null, effort?: string|null,
          compatibility: { <setting id>: bool },   // only the switches the session holds; empty while it follows
          pinned, locked, send_mode: "now"|"when_idle"|"manual", started_at, ended_at? }
BackgroundTask { id, type?, description? }
PendingInteraction { id,                     // this sighting of the prompt; an answer names it
                     call_id?,               // the tool call it belongs to, as the conversation feed's `tool_call.call_id`
                     kind: "permission", tool, category?: ToolCategory, title?, detail?, input, input_truncated?: true,
                       choices: { id, label, effect: "allow"|"allow_remember"|"deny"|"deny_remember"|"other",
                                  text?: "optional" }[]
                   | kind: "question",
                       questions: { text, header?, multi_select: bool, options: { label, description? }[],
                                    free_text?: "instead"|"with" }[],
                       dismissible: bool }
SessionContext { tokens, window?, used_percent? }
Page    { id, session_id, content: PageContent, submission: { "<field>": string|number|boolean|string[] }|null, submission_revision, created_at }  // session_id: the session that pushed it, a console session or a project session
Settings  { auto_close_idle_shell_terminals, auto_pull_repositories, auto_delete_unresumable_archives, resume_sessions_on_start, auto_approve_session_requests, auto_approve_resume_requests,
            auto_approve_account_switches, auto_approve_handoffs, auto_approve_scheduled_task_changes, ask_questions_as_choices, keep_sessions_in_own_project, memory_enabled,
            interface_language: string|null, keep_awake, keep_awake_when: "always"|"working", auto_select_account, auto_switch_on_usage_limit, auto_start_quota_windows, daemon_update_check, daemon_update_channel: "stable"|"beta", notify_session_waiting, notify_scheduled_task_failed, notify_scheduled_task_condition_not_met, notify_scheduled_task_started, default_clone_dir, accounts: Account[],
            account_order: { "<agent>": (string|null)[] },
            provider_settings: { "<agent>": { "<setting>": boolean|string|null } } /* every provider's every setting: the value in effect (see below) */,
            agent_tags: { "<agent>": string[] } /* an agent without tags has no entry (see below) */,
            default_account_names: { "<agent>": string }, disabled_default_accounts: string[] /* agents' wire names */,
            git_workflow: GitWorkflowSettings /* defaults: "worktree", false, true, "ask", false */,
            versions: { "<path>": number } /* see "Checked writes" */ }
AccountLogin { agent, account: string|null, status: "starting"|"waiting"|"succeeded"|"failed"|"cancelled"|"timed_out",
               authorization_url: string|null, device_code: string|null, opened_by_agent: bool,
               failure: { code, params, message }|null }
GitStatus { project, repository, branch?, detached, upstream?, ahead, behind,
            activity: "idle"|"checking"|"pulling"|"pushing", error?,
            error_code? }                            // left out when there is none, where `error` is null
AgentAvailability { agent, availability: "not_determined"|"available"|"unavailable", default_account_dir? }
ShellTerminal { id, project_id, worktree, cwd, title, renamed, state: "running"|"exited", busy, created_at,
                screen_inexact?: true,      // the first paint was rebuilt from a holder's raw tail after a restart; absent otherwise
                holder_link?: "pending" }   // while the holder that runs its shell cannot be linked to; absent otherwise
```

`Project.remote_url` is the git remote URL of the project's repository, recorded for every source and absent when
the directory is not a repository or has no remote. It is the URL as written in the configuration, before any
`url.<base>.insteadOf` rewrite, which is a setting of the machine and not of the repository; a clone starts from the
URL the request gave it and converges on the configured one at the next read. Of the remotes, `origin`'s is
recorded, else the branch's upstream remote's, else the first one listed (by configuration scope: system, global,
local, worktree): `origin` comes first so that the value says where the working tree came from and does not move
with the checked-out branch. It is written when the project is associated, re-read for every project once at daemon
start, and kept current by the git status check (step 3 of "Daemon behaviour, per project"); a change reaches
clients as `project_upserted`.

`Session.role` describes capability independently of the reporting relationship in `bound_to`: `coordinator` can manage
child sessions, and `worker` cannot. It is stored with the session and present on every session record. Console sessions
are coordinators. A project session without a parent is a coordinator; a project session with a parent is a coordinator
when that parent is a console session and a worker when it is a project coordinator; the role is set when the session is
created, and a coordinator bound to a console session afterwards keeps coordinator capability. A coordinator remains one
even when it has no child sessions. Whatever clears a session's parent also makes it a coordinator. The daemon's
capability checks (the MCP tool catalogue, who may own a session) read this field. MCP session records carry the same
`role`; their `owner` and `owner_kind` fields describe the parent, independently of the role. `Session.kind` is
`console` or `project`.

`Page.content` is the stored page after `show_page` embeds any attached files: `{ title?, body: Component[] }`, a tree of
components that the panel renders itself. Every component is an object whose `type` names its kind, with that kind's
properties beside it and an optional `visible_when: { field, equals }` that shows it only while the input field named
`field` holds `equals` (a multiple choice: while its selection contains it; a toggle: the boolean). The kinds are:

- layout: `section` (`heading?`, `children`), `columns` (`children`, one column each, 2 to 4), `tabs` (`tabs`, at
  least two `{ label, children }`, one shown at a time) and `divider` (`label?`);
- content: `markdown` (`text`: GitHub-flavoured, raw HTML shown as plain text, an image only from a `data:image/…` URL, an
  external link opened in the system browser), `callout` (`text` as Markdown, `title?`, `tone?`: `info`, `success`, `warning`
  or `danger`), `key_values` (`items`, each `{ key, value }` with a string, number or boolean value), `stat` (`label`,
  `value` a string or a number, `change?`, `trend?`: `up`, `down` or `flat`, `sentiment?`: `positive`, `negative` or
  `neutral`), `code` (`code`, `language?`, `label?`), `diff` (`diff`, a unified diff, `label?`), `copyable` (`text`,
  `label?`, `monospace?`), `table` (`columns`, each `{ label, align? }` with `align` `start` or `end`; `rows`, each an
  array of a string, number, boolean or `null` per column; `caption?`, `sortable?`, `filterable?`) and `chart`
  (`option`, `height?` from 160 to 720 pixels, `summary?`);
- input fields: `text`, `textarea`, `number`, `date`, `time`, `datetime`, `radio`, `select`, `checkboxes`, `toggle` and
  `slider`, each with `name`, `label`, `description?`, `required?` (every kind but `toggle` and `slider`) and its own
  optional `default` and limits;
- submitters: `submit` (`label?`, and an optional `name` and `value` together) and `choices` (`name`, `label?` and
  `options`, a button for each).

The schema in `contracts/protocol/` has every property of every kind, except what a chart's `option` holds, which it
types as an object: the daemon checks the option against its own chart schema only, an allow-listed subset of an ECharts
option, which `page_guide` hands to the agent with the `charts` topic. The tool hands the schemas of the other kinds,
and of the page object, by topic too. The daemon validates a page before it stores it (see `show_page`). Beyond each
kind's schema (types, required properties, no property the kind does not list, no blank string where one is required,
and bounds: `rows` up to 40, a `pattern` up to 512 characters, every length or selection count a 32-bit unsigned
integer), it refuses a page unless:

- names are unique among the input fields, a submitter's name is not an input field's, and a `choices` name is used by
  no other submitter;
- a page with input fields has a submitter, and a `submit` has `name` and `value` together or neither;
- the options of a choice have distinct values, a default is the value of an option (for `checkboxes`, each once, as
  many as `min_selected` and `max_selected` allow), and `min_selected` is at most the number of options and not above
  `max_selected`;
- `min_length` is not above `max_length`, a number's `min` not above its `max` (a slider's below it), a date's or
  time's `min` not after its `max`, and each default is within its field's bounds;
- every date, time and date-and-time is well formed and exists;
- a text field's `pattern` compiles as a JavaScript regular expression, as the panel tests it: `^(?:pattern)$` with the
  `v` flag, else `u`, else none, and the field's `default` matches it;
- `visible_when` names an input field of the page outside the component (not its own, nor one inside the section,
  columns or tabs it is set on) and a value that field can hold, for a choice the value of one of its options;
- a tab holds no input field and no submitter, at any depth, and `columns` has 2 to 4 children;
- a table row has one cell per column;
- a chart's option stays within the subset; every series names its `type`; a series on axes (`line`, `bar`, `scatter`,
  `heatmap`) has `xAxis` and `yAxis`, and the two it is drawn on are in one grid; a `radar` series has a `radar` with
  its `indicator`; a `heatmap` has a `visualMap` and two `category` axes; and every `gridIndex`, `xAxisIndex`,
  `yAxisIndex`, `radarIndex` and `seriesIndex` names one the option has.

A client shows nothing for a component whose `type` it does not know.

`Page.submission` is `null` until the page's form is submitted, and then the object the submission carried: one key per
submitted field and the pressing submitter's `name`, in the order sent, each a string, a number, a boolean or an array of
strings. It is set when `submit_page` accepts the submission for delivery, before the message is written, and cleared
again only when the delivery certainly failed (see `submit_page` and `page_submission`). `Page.submission_revision`
counts those changes: 0 for a page never submitted, raised by one in the same store write as each mark and each
clearing. A client hears of a page's submission from `page_list`, `page_created` and `page_submission`, which can
arrive in any order (a list computed before a change can land after its `page_submission`, and two announcements of
one page can land in the opposite order to the changes), so it keeps, per page, whichever it has heard with the higher
revision; it remembers a `page_submission` for a page it does not hold yet, in a session it has asked to list or holds
the pages of, until the page arrives, and forgets it on `snapshot`.

`Session.terminal_title` as a client receives it is the session's resolved title, not the terminal's own: the title the
agent's own records name the conversation with, else the task in the last terminal title with the agent's decorations
taken off (spinners, status glyphs, activity and approval markers, the agent's name, the project's name), else for Codex
a stand-in from the conversation's first prompt. It is absent when none of them says anything, and then clients use
`title` alone. So it can be set while the agent has sent no terminal title, and an empty or placeholder terminal title
does not by itself leave it absent. The daemon sends a `session_upserted` for a title change only when the resolved
title changes: a spinner turning or a status glyph switching in the terminal title changes nothing.

The store keeps the terminal title as the agent sent it, and the record titles beside it (the name and the first prompt
read from the agent's own files, which survive process exit, archiving and restart). The terminal title is the last
valid UTF-8 one emitted by the session's current process with OSC 0 or OSC 2, terminated by BEL or `ESC \`. The daemon
observes the PTY independently of attached clients, keeps at most 4096 title bytes, trims surrounding whitespace, drops the animated activity
glyphs it starts with (the set listed under "Leading activity glyphs" in `docs/product/session-titles.md`) and rejects
control characters. A title left blank by that clears it. It is stored independently of the user-managed `title`, retained
across archiving, process exit, daemon restart and resume until the next valid title, and the resolved title is carried
by `session_upserted` and snapshots. Unsupported OSC commands and titles inside other control strings have no effect;
raw terminal output is passed through unchanged. A repeated equal title causes no event. An older process cannot replace
the title once a successor has been registered for the same session.

`Session.context` is the session's current context size from the agent's native records or its running launch.
`tokens` measures the main conversation's context, a gauge of whether continuing the session is getting expensive. It is not
a cumulative usage count or a billing figure, and subagents and side calls (title generation, summaries, classifiers)
never count. It is persisted independently of other session changes and retained when archived or restarted, and it
falls again after a compaction, a revert or a rewind: there is no "never lower" guard. Missing `context` means unknown,
not zero. `window` is the context-window limit, present only once the agent has given one; and `used_percent`, in
whole percent from 0 to 100, is how much of it is in use by that agent's own formula, present only with `window`. The
daemon computes it so that clients stay agent-agnostic.

- Claude Code reads the main transcript only, never the `subagents` directory. The value is the input of the last
  `assistant` line that is not a sidechain, `<synthetic>`, `isUnmetered` or `isApiErrorMessage` line and carries input:
  `input_tokens` plus `cache_creation_input_tokens` plus `cache_read_input_tokens`, with output left out. When
  `message.usage.iterations` exists, its last `message` or `fallback_message` entry stands in for the top-level
  usage. A `compact_boundary` line makes the context unknown until the next qualifying `assistant` line. The
  transcript records no window: `window` is the `context_window.context_window_size` Claude Code last gave the
  status line Octoboard injects (see `POST /context-window/:session`), kept across a compaction, and failing a report
  since the daemon started, the one stored with the session. `used_percent` is
  `round(tokens / window * 100)`, capped at 100, as Claude Code's own status line computes it. A session whose Claude
  Code runs no status line of Octoboard's (a version not known to be 2.0.0 or later, or a managed `statusLine` that
  outranks it) has no `window`.
- Codex reads the last `event_msg` `token_count` record whose `info` is not null: `tokens` is
  `info.last_token_usage.total_tokens` and `window` is `info.model_context_window`. `used_percent` is 100 less the
  percentage left that Codex's own `/status` shows, which counts a fixed 12,000-token baseline as neither used nor
  available: left = round((window - 12000 - max(0, tokens - 12000)) / (window - 12000) * 100), so 18,999 tokens of a
  475,000 window is 98% left and 2% used. A thread's head rollout after a revert has no `token_count` until its next
  turn; until then the last one in the file it continues, before the point it continues from, is used, or failing that the nearest earlier file of the thread that has one. A forked thread
  stays unknown until its first turn.
- Grok Build reads the session directory's own `updates.jsonl`, not the `usage.json` ledger (whose totals include
  subagent calls; the file only marks the session directory): `tokens` is the last `params._meta.totalTokens`. An
  `auto_compact_completed` update gives the size after the compaction (`tokens_after`), and a later line that repeats
  `tokens_before` is ignored. `window` is `contextWindowTokens` of the directory's `signals.json`, and `used_percent`
  is `floor(tokens / window * 100)`, as Grok's own `contextWindowUsage`. A forked session copies its parent's files and
  so starts with its parent's figure.
- Pi's launch extension reports the native context projection and model window, including after an in-memory rewind
  and when a compaction makes the size unknown. Without a live report, the collector reads assistant usage on the
  persisted branch.
- Qwen Code reads the prompt token count from the chat's current branch. Its running launch's `Stop` hook supplies
  the window, independently of the count, so a recorded rewind can change the count between reports.

A change of native conversation id clears the old context; switching accounts with the same conversation preserves it.

`Session.observed_model` and `Session.observed_effort` are the model and reasoning effort the agent's own records show
the session running with, in the agent's spelling; they are not `model` and `effort`, which are the launch overrides.
The last record that names one wins, and a value the records do not show stays unknown rather than being cleared, except
that a Codex `turn_context` naming a model and no effort clears `observed_effort` (see `Session.default_effort` below).
Claude reads the `message.model` and the top-level `effort` of the main transcript's assistant lines, skipping sidechain
lines and the `<synthetic>` model, and never the subagent transcripts, which run other models. Codex reads
`payload.model` and `payload.effort` of `turn_context` records. Grok reads the summary file's `current_model_id` and
`reasoning_effort`, the configured ids rather than the ones a request was served by. They are stored and collected like
`context`, retained when archived, and cleared with it when the native conversation id changes.

A `set_session_model` that restarts the session clears them too, once its process is down, while its conversation id
stays, and one that only records values for an `interrupted` session clears them the same way. What the records held at that moment is the old process's and is not read for them again — not after a daemon
restart, not from the copy an account switch carries into another account's directory, and not from a Codex rollout
compressed afterwards or written out again uncompressed when Codex resumes the thread — so only what the relaunched
agent records after it fills them; a Grok summary file still exactly as it was names no model either. A record file
whose beginning no longer matches what it held then is read whole, as new.

`Session.default_effort` is the reasoning effort the agent runs `observed_model` at by itself, present only where the
records name that model but no effort and the agent's own catalogue gives the model a default. Only Codex produces it: a
`turn_context` with no `effort` means no layer of Codex's configuration set one, so the model runs at the
`default_reasoning_level` its entry in the account's `models_cache.json` gives; such a `turn_context` also clears an
`observed_effort` an earlier turn named. It is never stored: the collector works it out again on each pass, from the
`observed_model` and `observed_effort` that pass records and the catalogue file as it is then (a catalogue or account
directory that cannot be read keeps the value worked out before), and a change is announced with `session_upserted`,
together with the observed values that make it apply. A client shows it in place of `observed_effort` where that is
absent, ahead of the session's launch override and its inherited default, since the records show the session running
with no effort set.

`Session.background_tasks` lists the work a Claude Code or Grok Build session has left running in the background,
including its named subagents (`type` `"subagent"`); it is `BackgroundTask { id, type?, description?, command?, standing? }` as the agent's
hooks name each entry (for a Grok shell command, which has no description, its command line). Codex sessions never have
one. The daemon keeps it on disk across its own restart while the session's process keeps running, and drops it when
that process exits. Every `Stop` replaces the list with the one it carries, so a `Stop` without tasks empties it (Grok's
teardown `Stop`, `reason` `"shutdown"`, is no turn end and leaves it); a `StopFailure` clears it; and a completion
notification, which the agent delivers to the session as a prompt naming the finished tasks, removes just those. On Grok
Build nothing else changes it: each finished task wakes the session for a turn whose `Stop` lists what is left, and its
subagents' own events are not read. On Claude Code, between turns, a subagent's own events keep it current, because a
subagent woken by its background work runs without the session having a `Stop`: a `SubagentStop` replaces the list with
the session-wide registry it carries, less the stopping subagent's own entry, and a `SubagentStart` adds that subagent.
Only a subagent with an `agent_type` counts (the internal helper agents have none), the two count only while the session
is `idle` (inside a turn its own `Stop` lists everything), and neither changes the session's status. A subagent that
started within the last two seconds stays in the list through a `SubagentStop`, whatever the registry says, because
hooks run as commands can arrive out of order. A `SubagentStop` that would leave the list empty takes effect two seconds
later instead, because one subagent stopping and the next starting arrive in the same instant; a `Stop`, a `StopFailure`
or a `SubagentStop` that leaves something running in that time takes it back, a `SubagentStart` applies it at once
before adding itself, and a completion notification does neither. The list is present on the record, and published, only
while the session is `idle`: for any other status it is absent, though the daemon keeps what it was told for the next
time the session is idle. An idle session with tasks takes messages like any idle session; the tasks only say that its
work is not over.

`BackgroundTask.command` is the command line the task runs, where the agent names one (a Claude Code shell or monitor
task; absent for a subagent). `BackgroundTask.standing` (absent when false) says the task runs on with nobody waiting on
its end: a service listening on a port, or a passive watcher. A standing task stays listed, and a handoff lists it, but it
is not work the session is held on for what only shows or paces the session: a client does not show the session as
working in the background for it, "Prevent sleep" does not count it, and it does not keep an idle session from being
`idle_after_report`; a session whose tasks all stand reads as `idle`. What ends the agent's process still counts every
task, a standing one included, since it stops a server too: the quit confirmation and `octoboardd stop`, archiving,
opening the session in its agent's application, a change of an account's sharing, and the refusals that read the session's
work (such as `session_working`'s) all see the tasks as before. On Claude Code a `Stop` marks standing from the start a
monitor with no `command`, `server` and `tool` (one Claude Code arms by itself, such as an artifact's live updates), and
the daemon marks standing a task with a `command` once its processes have been seen listening on a TCP port by four looks
in a row (a script someone awaits may open a port briefly): the daemon looks every two seconds, at the agent's direct
children whose command line carries the task's command (the shell Claude Code runs it in) and what descends from them,
so a server that begins listening after the turn is found, and a task goes back to not standing at the first look that
finds no listener. An agent whose provider names no such marker has no task marked by a port. Only a task standing from
the start, a passive watcher, can end a turn: a Claude Code `Stop` that lists only such tasks is a turn end like one that
lists none, so the turn is closed and reported as usual; neither the look for a port nor the `idle_prompt` backstop closes
a turn, which stays open while any task is listed.

`Session.paused` is `true` on a session at its prompt (`idle`) whose last turn ended abnormally, and absent otherwise.
It is a plain flag: it names no reason. A turn ends abnormally when the user cancels it or an owner's
`interrupt_session` does, when a declined permission prompt or question ends it, when it stops on a usage limit, and
when it fails (an overload, a network or API error, a Codex turn that failed), and when the session's process ends while
a turn is in progress. It is set by Claude Code's `StopFailure`, Codex's `Interrupt`, Grok Build's `StopCancelled` and
`StopFailure`, by the cases recovered outside the hooks: a Claude Code decline or interrupt found in its transcript, a
Claude Code or Grok Build cancel only the terminal title shows, and a Codex turn that failed, found in its rollout; and
by the session losing its process — exiting, interrupted, archived, or left behind by a daemon that went down — while
its agent was `working` or `waiting_user`. That is the agent's own status: a waiting session request that holds the
record at `waiting_user` over an agent at its prompt does not count, except where the daemon went down without stopping
its sessions and the record is all that is left to judge by. A hook event the daemon has already queued when the process
exits or the daemon shuts down is applied first, within a bound, so a `Stop` it carries decides how the turn ended. An
end of the turn that was cut short, posted after the process ended by a hook the agent did not wait for (Codex's, Claude
Code's command hooks), is still taken for that turn when it names it (Claude Code's `prompt_id`, Codex's `turn_id`, Grok
Build's `promptId`) and arrives within ten seconds of the end: a normal end clears the flag while the session is still
without a process from that end, and nothing of such an event reaches a process started since. An end that names no
turn, or another one, does not clear it. It is cleared when a turn ends normally (a `Stop`, with or without background
tasks), when a Claude Code `SessionStart` begins a fresh conversation (`source` `startup`, or `clear` after `/clear`; a
`resume` or `compact` leaves it), when the session's own status moves off its prompt (the next prompt makes it
`working`; a waiting session request that holds the record at `waiting_user` leaves it), and when the agent no longer
has the conversation and the next launch opens a fresh one; Grok Build's `idle_prompt` backstop neither sets nor clears
it. It is stored with the session, so it outlives the process: a resume, an account switch or a change of model and
effort that brings the session back at its prompt brings it back paused when its last turn ended abnormally or was cut
short, and a process that ends while the session is at its prompt leaves it as it was. It is present on the record, and
published, only while the status shown is `idle`. It does not change `status`, and a paused session takes messages like
any idle session.

`status` `dormant` is a live session whose terminal shows one of Claude Code's views of its background agents (a
subagent's view, the agents view, or the task list holding focus). It is computed in the status a client is shown and
never stored, over a stored `working` or `idle`; a session held for the user by anything else (a hand a hook or a
session request raised, a trust confirmation, another recognised dialog) still reads `waiting_user`. The session holds
its messages exactly as it does for a recognised dialog (`agent_dialog`) and refuses `interrupt_session`, but it is
not waiting for the user, so it raises no hand: its owner is not told it waits, and it is not counted as waiting. An
automatic account switch leaves it alone, and an owner's `set_session_model` refuses it as it does `waiting_user`;
both refusals carry `session_waiting_for_user`, with a message that names the view.

`Session.switching_account` is `true` while an account switch holds the session, whether `switch_session_account` was
asked by a client or by a parent's tool, and is absent otherwise. It is true from the moment the switch takes its claim
on the session (so before the process is ended) until it releases it, which is after the relaunched process has been
watched for its come-up and after any revert to the old account, so it spans a failed switch too. It is held in the
daemon's memory only, never stored, and does not change `status`, which reads `interrupted` while the process is down.
Taking and releasing the claim are each announced with a `session_upserted`, and a `snapshot` carries it for a switch
that is under way. The other operations that claim a session (a handoff, a transfer of branches, a binding change) do
not set it.

`Session.prompt_on_launch` is `true` while a launch of the session that will hand the agent a prompt is under way, so
that the session is `working` once it is up, and is absent otherwise. It lets a client order a session that shows
`starting` (a launch, or a relaunch for an account switch or a change of model and effort) by the status it is about
to have. It is set for a new session opened with a task (a brief, an approved session request's opening prompt, a
handoff's brief) from the record that first announces it, and for a relaunch given an instruction (the prompt to carry
on a turn after a switch or a change of model and effort, a resume's instruction) from the moment the relaunch is
decided to carry it. A relaunch with an owed owner notice carries the flag too, even without a caller's instruction,
since the notice is handed to the agent as a prompt. For a switch or a change of model and effort that is only after the old process has ended, since
whether its turn is carried on is read from the conversation then, so a switch is first announced as
`switching_account` without it. It ends when the launch's claim is released, announced with a `session_upserted`, and
is absent for a session the user opened without a task, a resume without an instruction, and a relaunch that carries
nothing on. It is held in the daemon's memory only and never stored.

`Session.screen_inexact` is `true` while the session's process was found running by a daemon that did not start it (a
restart that left the terminals in their holders), so that the screen a client is first painted was rebuilt from the
last of the raw output the holder kept, not followed from the start, and may differ from what the agent has on its own
screen until the agent redraws it. The daemon makes the agent redraw by resizing its terminal one row smaller and back
(one row larger and back at a single row) once it has taken the process over. A process taken over after a planned stop
(see "`POST /planned-stop`"), whose screen the previous daemon saved and whose holder reports the same handover, a whole
tail since it and the screen's size, has its screen restored as saved instead, with only the tail since the handover
replayed over it. The flag then stays absent unless the previous daemon had it set or the saved screen is marked inexact
("`POST /planned-stop`" says when it is); a screen marked inexact is restored all the same, with the flag set, and the
program is asked to redraw it as for a rebuilt one, while no redraw is asked for otherwise. The flag is absent for a
process the daemon started itself, lasts as long as the process does, is held in the daemon's memory only and never
stored, and is carried by every `session_upserted` and `snapshot` while it holds. A session whose process ended keeps
whatever screen the daemon had rebuilt, as any ended session does.

`Session.holder_link` is `"pending"` while the holder that runs the session's process runs but the daemon cannot link to
it: a refused connection, a handshake that times out or a link that keeps dropping says nothing of whether the holder
can go on, so the daemon keeps trying, pausing longer after each try (up to 30 seconds between tries), for as long as
the holder's process runs. Meanwhile the process goes on, unreachable: what is asked of it (input, a resize, a stop)
fails, and the session stays claimed, its stored status kept: it is not interrupted, and a resume or a launch of it is
refused, with `session_already_running` where the link dropped while this daemon ran the process and with
`session_already_starting` where the daemon started without reaching the holder. A start that cannot link to a holder
holds the sessions the holder runs so, and also every session in a running status that no recorded launch places, while
such a holder is left; only when there is such a session does it put off resuming the interrupted sessions until no such
holder is left. Once the holder is linked to again, the field is absent again, and a session whose process the daemon
takes over then is marked `screen_inexact`; once the holder is known to be gone (its process or its registry file is),
the session is interrupted. The daemon's ordinary stop ends such a holder by its process, so its sessions are
interrupted as every session is. The field is held in the daemon's memory only, never stored, and carried by every
`session_upserted` and `snapshot` while it holds.

`Session.standing_notices` lists the standing `session_notice`s of the session's running launch, in the order they were
raised, each as `{ code, params, message, at }`: `code`, `params` and `message` as the event carried them (see "Coded
messages"), and `at` the time it was raised, in milliseconds since the epoch. A notice raised again with the same `code`
and `detail` param replaces the one kept, in its place, with its new `at`; a client that lets the user dismiss a notice
tells a notice raised again from the one dismissed by `code`, `detail` and `at`. A notice leaves the list when it is
withdrawn (`session_notice_withdrawn`) and every notice leaves it when the launch's process ends, so a session with no
process has none and a later launch starts with only its own. The notices a launch has when its process starts are also
kept with its terminal by the holder that runs it, so a daemon that adopts the launch after a restart or a planned stop
lists them again, with the same `at`. The field is held in the daemon's memory only, never stored, and carried by every
`session_upserted` and `snapshot` while it is not empty.

A launch starts the agent's CLI at one of three tiers, from the most of Octoboard's additions down: `enhanced` (the
provider's own plan), `reduced` (what the provider knows a release of the CLI takes, started after the CLI exited as it
started), and `bare` (the CLI as a person starts it for the session: no hooks, MCP server, role or settings of
Octoboard's). A launch goes only down: it starts at `enhanced` unless that cannot be prepared (`launch_enhancements_unavailable`),
and goes down one tier when the CLI exits as it starts (`launch_retried_plain`, or its provider's own notice for what a
reduced launch leaves out). The terminal's meta, which the holder keeps beside the notices above, also records the
launch's `tier`, the `agent_version` of the CLI where it could be told, and `first_hook`, when a hook of the launch is
due (`at_start`, `with_first_turn` or `never`, as the provider answers for the launch), so a daemon that adopts the
launch answers for it as the daemon that started it did and watches for its hooks (`hooks_not_received`).

One daemon collector checks live sources at a one-second interval, reading only newly completed JSONL lines and skipping
unchanged files. Updates appear when the agent writes its own record, which may be after a model call or turn completes;
streaming tokens are not estimated. Existing archived records are read once at daemon start if still available, and a live
session gets a final scan after its process exits. Missing, malformed or unsupported data leaves the last valid context intact.
Filesystem work runs on one blocking worker, source paths are indexed once per account in a pass, line parsing is capped at
8 MiB per record, and changed contexts commit in one transaction before `session_upserted` events. Source identity is checked
again under the store lock so a stale scan cannot write a previous conversation's context after a resume or account switch.

`Session.origin` is `console` for a session started by a session's `open_session` tool (a console session, or a project
coordinator) and `user` for one the user opened, or that the user approved through `request_session`.

`agent` is a provider id: the id of one of the providers the `snapshot`'s `providers` lists (today `claude`, `codex`,
`grok`); a request naming any other is refused as `unreadable_request`. A per-agent record such as
`Console.accounts` or `launch` is an object keyed by provider id that a record from the daemon holds an entry in for
every served provider, in the order `providers` lists them; in a request a key left out leaves that agent's value as
the request's field otherwise says, and a key naming no served provider is ignored. An `Account` is a named config directory of one agent, kept
application-wide and referred to by id wherever a config directory is referred to — a console's per-agent field, a
session's own copy of it. `Account.name` is required and unique within `agent`, compared trimmed and case-insensitively
(not compared across agents); the default account's own name takes part in that comparison, even though it is not a row
here — see below. `Account.config_dir` is an absolute, lexically normalised path; existence is not checked when it is
set (Claude Code creates a missing directory on first run, and the daemon creates a missing Codex directory before
launching it; Grok Build is checked at launch instead). The whole account list travels as `Settings.accounts`, and a
client is told about any change to it through `settings_updated` — there is no separate account event.

`Settings.account_order` stores each agent's account display order by agent wire name; `null` names its default
account. Clients ignore deleted IDs and append accounts not yet present in the order, keeping their original list
order. An agent with no saved order uses the default account first, then its owned accounts in their original list
order. The order is machine-local, changed only by the user's client, and omitted from agents' settings tools. A
configuration export that includes the accounts carries it as the order of each agent's `accounts`, with the default
account's place beside them. Automatic account selection takes an agent's accounts in this order: it breaks a tie
between accounts ranked alike and, when none ranks and the inherited account cannot open, decides which other account
is taken (see `auto_select_account`).

`Settings.added_agents` is the ordered list of agents the user has added, persisted with the other settings and sent
with them; only these are offered for a new choice. `add_agent` appends an installed agent and `remove_agent` takes one
off, keeping its accounts, which reappear when it is added again, and `reorder_agents` sets the order, which clients use
wherever agents are listed. The list is decided once: a fresh database starts
undecided and are filled as soon as every agent's availability is determined (`agent_availability_updated`) with the
agents that are `available` plus those that have accounts, in the order `providers` lists them, announced by
`settings_updated`. An undecided list is sent as `null`, which a client must not
read as the empty list of a user who removed every agent. The fill waits rather than reading `not_determined` as not
installed, so an installed agent is never left off it; a run whose login-shell snapshot does not complete leaves the
list `null` until the next start, and `add_agent` is refused with `agent_availability_pending` meanwhile. Once decided,
a list the user emptied stays empty. The list is not part of a configuration export.

**Provider settings.** Each provider declares the settings the user can make for it, served in the snapshot as
`ProviderInfo.settings` (`SettingDescriptor`: `id`, unique within the provider; `kind`; `exported`; `shown_to_agents`;
`compatibility_with`). `kind` is `{"type": "choice", "choices": [{"value", "confirm"}]}`, one of the choices in the
order a client lists them (`confirm` marks one a client asks the user to confirm before saving), or
`{"type": "switch", "default": "on" | "off"}`, a boolean with the default it has until the user chooses.
`exported` says whether a configuration export carries the user's choice; `shown_to_agents` whether the agents'
`get_settings` returns the value in effect; `compatibility_with` names the provider whose configuration (MCP servers,
instructions) the provider reads while the switch is on. The daemon stores only the user's explicit choices, set by
`set_provider_setting` (and by a configuration import for the exported ones), and `Settings.provider_settings` gives
the value in effect of every setting of every registered provider, `provider_settings[provider][setting]`: a switch is
its choice, else its default; a choice setting is its choice, else `null`, which leaves the setting to the agent's native launch and resume behavior. A
stored value the setting no longer takes reads as unset, and one naming a provider or setting this build does not
declare is kept and ignored. The values are read at every launch, resume and account switch, so a running process keeps
what it started with.

The declared settings are:

- `claude` `approval_mode`, a choice `auto`, `manual`, `accept_edits`, `plan` or `bypass` (`bypass` has `confirm`),
  exported, not shown to agents. A null value passes no flag, leaving native configuration and resume rules to decide.
  The others become `--permission-mode auto`, `--permission-mode default` (not `manual`, which only Claude Code
  2.1.200 and later accepts), `--permission-mode acceptEdits`, `--permission-mode plan` and
  `--permission-mode bypassPermissions` on fresh launches and resumes alike, overriding the stored mode without editing
  any configuration file; `bypass` also adds `"skipDangerousModePermissionPrompt": true` to the launch's `--settings` JSON, so Claude
  Code's own first-use warning never appears.
- `codex` `approval_reviewer`, a choice `user`, `auto_review` or `full_access` (`full_access` has `confirm`), exported,
  not shown to agents. A null value leaves new launches to native configuration and resumes to saved permissions.
  Each explicit preset overrides `default_permissions`, `approval_policy` and `approvals_reviewer` for that launch:
  `user` uses `:workspace`, `on-request`, `user`; `auto_review` uses `:workspace`, `on-request`, `auto_review`;
  `full_access` uses `:danger-full-access`, `never`, `user`. These replace saved permissions on a resume without
  editing the account's configuration file.
- `grok` `approval_mode`, a choice `ask`, `auto` or `always_approve` (`always_approve` has `confirm`), exported, not
  shown to agents. A null value passes no flag, leaving native configuration and resume rules to decide. Explicit
  values become `--permission-mode default`, `--permission-mode auto` and `--permission-mode bypassPermissions`
  on fresh launches and resumes alike; the account's configuration is not edited. Native feature availability
  still applies: Grok falls back to asking when Auto is unavailable. Deny rules and hooks still apply in
  Always-approve mode. Sandboxed Grok launches are refused.
- `codex` and `grok` `claude_compatibility`, a switch with `compatibility_with` `claude`, exported and shown to agents:
  whether the provider's sessions load Claude Code's instructions (CLAUDE.md and rules), skills, agents, commands, MCP
  servers, hooks and permissions. Off until chosen, for both; for Grok Build, off leaves it to Grok's own
  configuration. Claude Code has no such setting.
- `claude` and `grok` `codex_compatibility`, a switch with `compatibility_with` `codex`, off until chosen, exported and
  shown to agents: whether the provider's sessions load Codex's instructions (AGENTS.md and rules), skills, custom
  prompts and MCP servers, and follow its hooks. For Grok Build the custom prompts are left to the instructions (see
  below).
- `claude` `simple_shell_commands`, a switch with `compatibility_with` null, off until chosen, exported and shown to
  agents. While on, every launch and resume appends one line to the `--append-system-prompt` role text, after the
  Codex-compatibility instructions when those are present, asking Claude to keep Bash commands simple enough for Claude
  Code's permission check to read, so that sessions stop less often for approval.

A provider that declares `compatibility_source` offers its MCP servers and its instructions to the providers made
compatible with it, through an interface of its own (`CompatibilitySource` in `src/adapter/mod.rs`; Claude Code's is
`src/adapter/claude/compatibility.rs`, Codex's `src/adapter/codex/compatibility.rs`), and may offer skill directories
and custom prompt files too, which only a consumer that can load them takes. A launch is handed the source of each
switch of its provider that is on (`LaunchSpec::compatibility_sources`, one per source provider, read through
`LaunchSpec::compatibility_source(<provider>)`), and the consuming provider reads a source only through it. In what a
source gives, a `${` in an `args` entry, an `env` value or a header value is always a reference to an environment
variable of the consumer's process; a source leaves out a server whose literal value holds one, and a consumer refuses
a server whose `command`, an `args` entry or `url` holds `${`, since it cannot tell a literal from a reference there.

A Codex launch with `claude_compatibility` on appends the source's instructions, with Codex named as the consumer
(`src/adapter/claude/compatibility.md`), to the `developer_instructions` it already passes, telling Codex to read the
user-level Claude Code configuration, in the directory Claude Code's default account resolves to (`CLAUDE_CONFIG_DIR`
of the launch's shell snapshot, else `~/.claude`), and the project's `.claude/` before working.

It also passes the MCP servers the source has for the session's working directory (for Claude Code: user, local and
approved project scope; the translation, stdio and streamable HTTP, is `src/adapter/codex/claude_mcp.rs`) as `-c mcp_servers.<name>.…` overrides,
and never over a server of the same name in Codex's own `config.toml`, in the project's `.codex/config.toml` or the
reserved `octoboard`. A stdio server's expanded `command`, `args` and `cwd` are on Codex's own argv
(`-c mcp_servers.<name>.command`, `.args`, `.cwd`) for the session: `command` and `args` reach the server's own argv
anyway, as under Claude Code, and `cwd` is a path, rarely a secret. Header values and `env` values stay off argv: they
are carried in the Codex process's environment (a header under `OCTOBOARD_CLAUDE_MCP_<n>_<m>_TOKEN`, an `env` entry
under its own name, which the server receives through `env_vars`). A server is skipped when it uses a transport other
than stdio and streamable HTTP (SSE, for one), has a `headersHelper`, or has a field that is not a string where one is
expected or is otherwise malformed; when a `${VAR}` in it has no default and `VAR` is unset; when its `env` or a
header value holds a NUL byte or its `env` has an invalid name; when its `env` would give a name a value other than
the one the shell or another server gives it; when its `env` names `TERM`, `GIT_CONFIG_*` or `OCTOBOARD_*`, which the
launch sets after the shell; when its `env` names a variable that steers Codex itself (`CODEX_*`, `OPENAI_*`,
`RUST_LOG`, `RUST_BACKTRACE`, `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` in either case, `SSL_CERT_FILE`,
`SSL_CERT_DIR`, `NODE_OPTIONS`, `DYLD_*`, `LD_*`) at any value other than the one it already holds; or when its `url`
takes a value from a variable or carries credentials or a query string.

A Grok Build launch with `claude_compatibility` on sets `GROK_CLAUDE_SKILLS_ENABLED`, `GROK_CLAUDE_RULES_ENABLED`,
`GROK_CLAUDE_AGENTS_ENABLED`, `GROK_CLAUDE_MCPS_ENABLED` and `GROK_CLAUDE_HOOKS_ENABLED` to `true`, except
`GROK_CLAUDE_MCPS_ENABLED` in the case below. Off, Octoboard passes nothing for either agent and each follows its own
configuration; Grok's own Claude support is on unless its configuration turns it off.

Grok reads Claude Code's MCP servers from `$HOME/.claude.json` and ignores `CLAUDE_CONFIG_DIR`. When the global config
file Claude Code reads for the launch (`CLAUDE_CONFIG_DIR/.claude.json` the shell snapshot exports) is another file than
`$HOME/.claude.json` of that snapshot, Octoboard adds Claude Code's servers from `ClaudeCompatibility` to the session's
copy of Grok's `config.toml`, under the rules of the Codex servers below with `OCTOBOARD_CLAUDE_MCP_<n>_<m>` for the
values (their `${…}` references are left to Grok to expand, not settled), and sets `GROK_CLAUDE_MCPS_ENABLED=false`
(the other four variables stay `true`) only once they are in the copy: a copy that cannot be read, parsed or replaced leaves the variable `true`, so Grok keeps reading the servers itself.
Where it reads the same file, or the shell exports no directory, nothing is added and Grok reads them itself; then a
name both Claude Code and Codex give is Claude Code's too, since the Codex server of that name is not added. Grok's own
`.mcp.json` source is left on in both cases (it does not apply Claude Code's approvals of project servers), so a
project's `.mcp.json` server can reach Grok from there as well as from the copy. With `claude_compatibility` off,
Octoboard does not try to hide any of Grok's native Claude, Cursor or `.mcp.json` servers from the Codex ones.

A Claude Code launch with `codex_compatibility` on takes three things from Codex's source, each built afresh at every
launch, resume and account switch:

- Its MCP servers, read from `config.toml` in the Codex home (`CODEX_HOME` of the launch's shell snapshot, else
  `~/.codex`), layered under the project's `.codex/config.toml` files from the repository root down to the working
  directory. A directory's file counts only where Codex trusts that directory, decided for each directory from the
  repository root down to the working directory on its own, as Codex decides it and before any file is read: the home's
  `config.toml` entry `projects."<directory>"`, else the entry of the repository's top (the nearest directory holding
  `.git`; a linked worktree's own top), else the entry of the main repository's root (the parent of the common git
  directory, whatever it is named). The first entry with a `trust_level` string decides, only `"trusted"` trusting; an
  entry without one is skipped, no entry is untrusted, and a trusted directory above the repository covers nothing, so a
  repository trusted with an untrusted subdirectory loads the repository's layer only. A file in play that cannot be
  read leaves no server. They are added to the launch's `--mcp-config` beside Octoboard's own server. A
  server is left out whole when Claude Code defines the name itself (a same-named `--mcp-config` server would replace
  it; with Claude Code's own files unreadable none is added), when the name is `octoboard` or holds anything but ASCII
  letters, digits, `-` and `_`, when it is `enabled = false`, has a `cwd`, `enabled_tools` or `disabled_tools`, is
  neither stdio nor streamable HTTP, or has a field of the wrong type; when its `command`, `args` or `url` holds `${`;
  when a literal `env` or header value holds `${` (Claude Code would expand it, Codex does not); when an `env_vars` or
  `env_http_headers` variable name cannot be an environment variable's; or when it needs a variable the launch lacks,
  as `bearer_token_env_var` does. A literal `env` or header value is put in the Claude Code process's environment as
  `OCTOBOARD_CODEX_MCP_<n>_<m>` and referred to as `${OCTOBOARD_CODEX_MCP_<n>_<m>}`, so no secret is on the command
  line; `<n>` is the server's position among all of the source's servers, sorted by name with the left-out ones
  included, and `<m>` the entry's within its `env` or headers. `env_vars`, `env_http_headers` and
  `bearer_token_env_var` become `${NAME}` references to the user's own environment (the launch's shell snapshot): an
  `env_vars` entry or an `env_http_headers` header whose variable is unset is dropped, as Codex would not forward it.
- Its skills and custom prompts, as the plugin `codex-compat` (a directory `codex-compat/` of the session's scratch
  space, passed with `--plugin-dir` only when it holds an entry; not `codex`, the name of the plugin OpenAI ships for
  Claude Code): skills are `skills/<name>`, links to every directory holding a `SKILL.md` in `.codex/skills` and
  `.agents/skills` from the working directory up to the repository root (nearest first, and a directory's only where
  Codex trusts that directory, as for its `config.toml` layers: an untrusted repository injects no skill; Codex itself
  loads project skills with or without trust, so this is a narrower offer), then the Codex home's `skills` and
  `~/.agents/skills`, one per directory name, dot-directories skipped. A skill the home's
  `[[skills.config]]` disables is left out without hiding a farther one of the same name. Codex 0.166 differs in
  finding a `SKILL.md` at any depth under a root, listing two skills of one name both and taking a skill's name from its
  front matter; the `[[skills.config]]` entries of a project's own `config.toml` are not read. Prompts are
  `commands/<name>.md`, links to (or, where the host makes no file links, copies of) the Markdown files of the Codex
  home's `prompts`. They are invoked as `codex-compat:<skill>` and `/codex-compat:<name>`; Codex's named `$KEY`
  placeholders are not substituted, and the instructions tell the agent to ask for or supply them.
- Its instructions (`src/adapter/codex/compatibility.md`), appended to the `--append-system-prompt` role text.

A Grok Build launch with `codex_compatibility` on edits the session's own copy of `config.toml` (never the user's file;
what it adds is not written back by the shared-config writeback), as a TOML document replaced whole, and appends to
`--rules`:

- Its MCP servers, from the same source as above, as `[mcp_servers.<name>]` tables (`command`, `args`, `env`, or `url`
  and `headers`; a server of type `sse`, which only Claude Code's source can give, is written as `url` and `headers`
  too). Grok expands `${NAME}` in `args`, `env` values and `headers` values, so a literal `env` or header value goes
  into the Grok process's environment as `OCTOBOARD_CODEX_MCP_<n>_<m>` (`<n>` the server's position among all of the
  source's servers, `<m>` the entry's) and the table refers to it; no value that may be a secret is written, though the
  literal parts of a value that mixes text with a reference and the default of a `${NAME:-default}` stay in the
  owner-only copy. `${NAME}` and `${NAME:-default}`, both of which Grok expands, are kept, and any other `${` leaves the
  server out. References to unset variables are settled as for Claude Code. A server is left out for the reasons above,
  and when Grok defines the name itself: in the copy of the user's configuration, or in a `.grok/config.toml` from the
  working directory up to the repository root; with such a project file unreadable none is added. A copy that cannot be
  parsed is left as it is.
- Its skills, as `codex-skills/<name>` links in the session's scratch space (directories are linked on every host),
  whose directory is appended to `[skills] paths` (created if absent, after the user's paths). The skills under an
  `.agents/skills` root, the project's and `~/.agents/skills`, are left out, since Grok reads those roots itself. Its
  custom prompts are not offered as commands: a `commands/` directory under a `[skills] paths` root is not loaded
  (Grok 1.0.77: `grok inspect` lists no such command), so the instructions tell the agent to read a prompt's file when
  the user asks for it by name.
- Its instructions, appended to the `--rules` role text, with Grok Build named as the consumer. Grok keeps the `--rules`
  of a session as it first got them, so turning `codex_compatibility` on or off changes the servers and skills of a
  resumed session but not its instructions.

`Settings.agent_tags` is the tags the user put on each agent, keyed by provider id: short free-form labels that
tell a session choosing an agent what the agent is good for. They belong to the agent, not to an account or a model,
apply to every account of the agent and are application-wide, so every client sees the same ones. The daemon keeps them
with the application settings, sends them in the connect snapshot's `settings` and broadcasts `settings_updated` when
`update_settings` changes them; an agent without tags has no entry. They are kept for an agent removed from
`added_agents` and come back when it is added again; it is for the client to offer and show only the added agents'
tags. Octoboard selects nothing by them.

`Account.share_default_config` is whether the account shares the agent's default configuration, and
`Account.share_default_config_incomplete` whether the last change toward that choice did not finish: it is set when a
change starts and cleared when one completes, so a change that failed part-way, or one the daemon stopped in, leaves
it set; only asking again for the recorded value or the opposite change clears it. This daemon always sends both; a client reads an absent one as false. Both start
false, are set by `set_account_sharing` (`update_account` repointing the account and `delete_account` turn it off
first), survive a daemon restart and stay local to this machine.

**Sharing the default configuration.**

- **What is shared.** A fixed list of items per agent (the daemon's `accounts/shared_config/items.rs`), between the
  account's directory and the default directory, the one the agent's default account resolves to
  (`AgentAvailability.default_account_dir`). Each item is linked to the default entry's fully resolved target. A
  thread database (Codex's `state_<n>.sqlite`) is shared only on a host whose SQLite follows a file link to the
  database's write-ahead log, which Windows' does not: there, two Codex sessions opening it by the link and by the
  default's path would each keep a log of their own and lose each other's writes, so the account keeps its own.
- **Turning it on.**
  - A configuration item the account holds is renamed to `<name>.bak-<stamp>`, then linked.
  - Conversation history is moved into the default directory, then linked. Where both hold a record of the same
    name, the copy written last stays and the other is set aside under `<name>.bak-<stamp>/` in the account's
    directory.
  - `history.jsonl` and Codex's `session_index.jsonl` are merged into the default's copy.
  - Codex's `state_<n>.sqlite`, where it is shared, is set aside with its `-wal` and `-shm`, and its thread rows are
    carried into the default's database, their rollout paths pointed at the default directory.
  - A directory item the default directory lacks is created there, empty; a configuration file it lacks is skipped.
  - The stamp and the default directory are recorded before anything is touched; a retry reuses them, and, until
    turning sharing on has completed once, redoes the database and history merges an earlier attempt left undone.
    A retry when the agent's default directory is no longer the recorded one is refused: the links already made
    lead into the recorded one.
- **Turning it off.**
  - First, rows of the default's Codex database and entries of the plugin registries (Claude Code's
    `plugins/installed_plugins.json` and `known_marketplaces.json`, Grok Build's `installed-plugins/registry.json`)
    that name a path through the account's directory are pointed at the default directory's own, so threads and
    plugins reached through the account stay usable for the accounts still sharing. An item whose records could not
    be rewritten stays linked and is reported.
  - The links are removed, recognised as leading into the default directory recorded when sharing was turned on
    (even when the default has moved since or is gone) or into the current one, and the backups made then are
    restored; an item with none is left absent.
  - The account gets empty conversation directories, and the conversation of every session on record in the
    account's directory, archived ones included, is taken back into them: every file the agent keeps of it (Claude
    Code's transcript with its sidecar directory and rewind checkpoints, every rollout of a Codex thread, those in
    `archived_sessions/` too, Grok Build's session directory) goes to the same path in the account's directory.
    Where the account already holds a file of it, the copy written last stays and the other is set aside under
    `<directory>.bak-<stamp>/`. A conversation another session outside the account records too is copied, and stays
    in the default directory for it. The default's Codex database forgets a thread taken out of it, even when its
    files left on an earlier attempt, and the thread's names are copied into the account's `session_index.jsonl`.
  - Every other conversation stays in the default directory.
  - A change never carried out, or one undone already, has nothing to undo and completes at once.
- **Plugin registries are kept leading into the default directory.** An agent run under a sharing account records a
  plugin it installs or updates by the account's spelling of the shared directory, in a registry that lives in the
  default directory. Those entries are pointed at the default directory's own spelling, as turning sharing off points
  them, after each session of the account has ended (once its exit is recorded), in the repair before each of its
  launches, and, for every account that shares or whose last change is incomplete, once as the daemon stops (an ordinary
  stop, after its sessions are ended; no account is begun once five seconds have passed) and once at daemon start. A
  registry is rewritten where the account's item links into the default directory, and where the account's directory is
  gone, from the spelling the account is recorded under; one that names nothing of the account's is not written, and
  keeps its bytes. A file a rewrite cut short left staged beside a registry (`.<name>.octoboard-<pid>`) is removed at
  these moments once the process of that pid is gone and the file is more than fifteen minutes old. While a session
  runs, a registry may name the account's spelling. A registry that cannot be rewritten, or an item that cannot be
  looked up, before a launch whose repair ran is told with the repair's failures, under its item and left `linked`, and
  when sharing is turned off it keeps the item linked; before a launch whose repair did not run (the last change
  incomplete, the default directory moved) and at the other moments it is logged and tried again at the next.
- **A change runs at once, or is refused.** It must not move files under anything running under the account's
  directory, so `set_account_sharing` is refused with `account_in_use` while one of the account's sessions (a session
  of the account, or one holding its directory) works there, as `in_use` counts it, or the account is being signed
  in. Octoboard's short agent CLI reads there (its plan quota, its models) do not refuse it: the change holds new ones
  back and waits for those running to end. The check and the account's lock are one step, so no launch can slip in
  between.
- **Idle sessions are restarted around it.** Once the change no longer waits for another account of the same agent
  (until then they stay usable), the account's sessions are judged again and its idle ones claimed, in one step: one
  that turned working meanwhile refuses the change with `account_in_use`, with nothing stopped or recorded. Otherwise
  their processes are ended, with what they started carried over to the relaunch as for `switch_session_account` (see
  "Process trees", which also says how a resumed session is told the trees the restart ended anyway), the change runs,
  and they are resumed on their conversations as `resume_session` resumes one, whatever the change's outcome, onto the
  directory as it then stands. A message Octoboard is sent for such a session from its claim on is held, and written
  into the resumed process when its launch would write one (its first hook, its trust screen released), as for any
  resume. When the session is not resumed it is dropped: told by `sharing_messages_dropped` when the session was not
  relaunched, covered by `sharing_resume_failed` when its relaunch failed. A prompt typed straight into its terminal in
  the moment before its process ends has its turn ended, and a draft typed there and not sent is lost with the process.
  While its process is down a client is sent such a session as `starting`, not `interrupted`. One archived, deleted or
  ended by itself meanwhile is not resumed; one whose resume fails, or that was never seen to end, is told as a
  `sharing_resume_failed` notice, and the change stands. A process that does not end in time stops the change before
  anything is recorded (`sharing_session_did_not_stop`), the others being resumed. Refused or stopped before the choice
  is recorded, a change leaves the account's last `failure` as it was; it is cleared once the choice is recorded.
- **The account is locked while its change runs**, from the check through the restart of its sessions. Creating a
  session of it, launching or resuming one (other than the change's own resumes), switching a session from or to it,
  handing one off from it, a second `set_account_sharing` for it, and removing or repointing it are refused with
  `account_sharing_in_progress`. `account_sharing` tells the progress, phase by phase and entry by entry.
- **Nothing is carried out later.** A change that fails is left as it is, the account marked
  `share_default_config_incomplete` and the failure kept in `account_sharing`; no launch, resume or switch retries
  it, and a session of an incomplete account still launches. The outcome is recorded only for the directory it was
  carried out on.
- **Before every launch** of a session of an account whose directory shares, each file item that is no longer a link
  to the default entry's resolved target is backed up (merged, for a history file) and linked again, and a directory
  item that is missing or links elsewhere is linked; nothing is repaired while the account is incomplete, either
  way (the session is given the directory its links lead into only while its `projects/` still links there, for
  auto memory below), or when the agent's default directory is no longer the
  one the links lead into (told as an `account_sharing_repair_failed` notice; the session is still given the
  directory the links lead into). What cannot be repaired is told as an `account_sharing_repair_failed` notice, and
  a Codex `state_<n>.sqlite` the agent's list does not name (one the host leaves unshared is named) as an
  `unshared_state_database` notice.
- **Auto memory.** A Claude Code session of an account whose directory shares is launched with
  `CLAUDE_CODE_REMOTE_MEMORY_DIR` set to the resolved default directory; no other session gets it, and nothing is
  written into the account's settings.

**Every agent also has a *default* account, which is not a row in `Settings.accounts` at all**: it is the state of
pinning nothing, named by `Console.accounts.<agent>` and `Session.account_id` being unset. It cannot be created or removed.
The user may name it (`set_default_account_name`, kept in `Settings.default_account_names` by agent); without a name a
client shows its own word for it, and the daemon compares account names against `Default`.

`Console.accounts` holds the account each agent's sessions opened in this console read, by id, one entry per agent;
unset means that agent's default account. `Project.accounts` is the same setting for the sessions opened in one project,
and has one state more than a console's: a `ProjectAccount`, an object tagged by `kind`, which is always present on a
`Project` record. `{"kind":"inherit"}` takes the console's reference for that agent (the state of a project that never
set one, and the one a deleted account leaves behind); `{"kind":"default"}` is the agent's default account even where
the console references a named account; `{"kind":"account","id":…}` is that account. A request may send `null`, or leave
the agent's key out where absent is meaningful, for inherit; a bare string is not accepted. A session reads only its own
agent's. The account a session opens under is resolved, in descending priority, from the one chosen for that session
(`open_session`'s `account`), else the project's reference for the session's agent, else the console's, else the agent's
default account; a console session has no project, so its chain skips that step. A project whose reference is `default`
ends the chain at the agent's default account, and one whose reference is `inherit` falls through to the console's.
Claude Code is launched with `CLAUDE_CONFIG_DIR` set to the resolved directory and Codex with `CODEX_HOME`, each over
any value in the user's shell environment; unset leaves that environment as it is. For Claude Code, pointing it at
`~/.claude` is not the same as leaving it unset, because Claude Code reads its global config from `<dir>/.claude.json`
whenever the variable is set and from `~/.claude.json` otherwise — which is why the default account is never offered as
a second, pinned account of its own. For Grok it replaces `~/.grok` (or the shell's `GROK_HOME`) as the *source*
directory the session's private home is built from, so the user's config, login, trust store and session records come
from it; Grok itself still runs against that private home. `Console.launch.<agent>.model` and
`Console.launch.<agent>.effort` are the model and reasoning effort a console session of the console is launched with,
one pair per agent in that agent's own spelling, read from the console when the session is opened or resumed; unset
means the agent's own default. Only a console session reads them. `Project.launch.<agent>.model` and
`Project.launch.<agent>.effort` are the same for a session of one project, and are read by that project's sessions
alone. `Console.project_session_launch.<agent>.model` and `.effort` are the pair a project session of the console falls
back to for each value its project leaves unset; unset means the agent's own default. A project session therefore
resolves each value as: the session's override, else its project's, else its console's project session value, else the
agent's own default; a console session never reads the project session pair. `Launch.compatibility` (in
`Console.launch`, `Console.project_session_launch` and `Project.launch`, by agent) holds the compatibility switches
(`ProviderInfo.settings` entries that declare `compatibility_with`) the level holds its own value for, `true` or
`false`, and only those. A launch resolves each switch as: the session's own `Session.compatibility` entry, else its
project's (project sessions), else the console's project session set (or, for a console session, the console's console
session set), else the agent's value in `Settings.provider_settings`; the first that holds one wins, read at every
launch like the model. `Session.model` and `Session.effort` are independent launch overrides, set when the session is
opened and changeable through `set_session_model`, the `resume_session` tool or an approved account switch. An absent
field inherits the project's current setting (else the console's project session setting), or the console's console
session setting for a console session, read at every launch; an explicit `null` uses the agent's own default even when
the parent sets a value. A string pins that value. Every launch, resume and account switch uses these overrides before
the inherited values. An override survives daemon restarts. `Console.icon` is the console's custom avatar, a
`data:image/...` URL of at most 256 KiB (the UI sends a 128x128 WebP or PNG); unset means the default glyph.
`Console.console_session_prompt` is the user's own text, stored trimmed, added after the built-in instructions in the
console's instruction file, inside user tags; unset means nothing is added. A configuration export carries it (see
"Configuration export"). The MCP tools neither read nor set it. `Session.bound_to` is the id of the parent session this
session reports to — a console session, or a project coordinator in the same project — or unset for an independent
session. It is set when the session is created and changed afterwards by `transfer_session` (a parent hands a child
session to another parent), `bind_to_session` (an independent project coordinator sets its parent), `bind_session` (the user binds an independent
project session to a parent), or `release_session` (the parent or user makes the session independent). Console sessions have no parent. A project coordinator can report to
a console session while retaining its child sessions and report panel: its `bound_to` names the console session and its
children's `bound_to` name it. Calling `bind_to_session` with a console parent preserves coordinator capability, as does
taking that coordinator's place in a `handoff_session` or transferring it to another console parent. A transfer to a
project parent, allowed only without any child sessions, changes it to a worker. Release restores independent
coordinator status and keeps its children. A project worker stays a worker when transferred to either kind of parent.
Creating a project session under a console session creates a coordinator, and under a project coordinator a worker. The
stored `role` distinguishes coordinator from worker independently of `bound_to`, so a coordinator keeps its capability
under a console parent. `report` and the synthesised report deliver to the parent; see
`docs/product/reporting-to-owners.md`, "Coordinators with a parent session" in `docs/product/hub-orchestration.md`, and
`docs/product/changing-session-owners.md`.

`Session.colour` is a console session's badge colour, one entry of a
fixed palette of sixteen, each written as its family name: `red`, `orange`, `amber`, `yellow`, `lime`, `green`, `teal`,
`cyan`, `sky`, `blue`, `indigo`, `violet`, `fuchsia`, `pink`, `brown` and `gray`. The ids are never shown to the user;
what each one looks like is the client's. A colour is assigned on creation (picked at random among the entries no other
non-archived console session of its console holds, or among all of them when every entry is held) and changed afterwards
only by `set_session_colour`; unset for a project session. `Session.ordinal` is a console session's place in its
console's history — one past the highest ever used there, never reused after archiving or deletion; unset for a project
session. `Session.account_id` is the account this session's own agent reads, by id, resolved as above when the session
is opened (unset means the default account), and changed afterwards only by a successful `switch_session_account`.
`Session.config_dir` is that account's directory at the same moment, written with it and never alone: each agent keeps a
conversation's transcript inside it, so `resume_session` relaunches with this value and not the account's current one.
It is unset for sessions started on the default account, which resume under whatever the shell exports at that moment. A
launch whose pinned directory no longer exists is refused — for every agent — only when the session has a conversation
to resume (`config_dir_unreachable`); a new session, or one with no conversation yet, launches into it instead. Grok
Build additionally treats a pinned source home that is not an initialized Grok home (`provider.grok.home_not_initialized`)
as a reason to launch bare against it, whether or not there is a conversation to resume, since it cannot safely create one the way the other two agents can, and refuses a switch to it.
`trusted_directories` is a list of absolute, lexically normalised directory paths, stored as given (no symlink is
resolved in what is stored). A project is trusted by one when its directory, as it really is on the file system, is the
directory that trusted path leads to or lies below it: the project's path is resolved with every symbolic link followed,
and the directory it leads to and each one above it are compared with the trusted directory by device and inode, never
by text. So `/a/Project` does not cover `/a/Project2`; a project reached through a link inside a trusted directory that
leads out of it is not covered, wherever its path is spelled; and a project whose path is spelled through a link into a
trusted directory, or in another letter case on a file system that ignores case, is covered, as is one under a trusted
path that is itself a link to a directory. Where either side cannot be resolved — nothing at the path, a link that leads
nowhere, a directory that cannot be read, a file system that reports no inode, or a look that takes more than a few
seconds, as on a mount that does not answer — the project is not covered by that directory; nothing falls back to
comparing the text. The decision is made each time it is needed (a confirmation recognised, the prompts repeated after a
`snapshot`, a directory added), so it follows where a link points then. They are added by `confirm_trust` with
`trust_parent_dir` and removed by `remove_trusted_directory`, which matches the stored text. The comparison looks at a
project's path only, not at its `host_id`: there is one local host today, and a second would need its own set.
`Project.trust_consent` is true once the user has agreed, in the dialog a `trust_prompt` opens, that Octoboard may press
any agent's trust confirmation for that project's directory without asking, and that press succeeded: it is the project
form of the one permission every agent shares, a trusted directory being the other, and it is not any agent's own trust
record. It is only ever set by `confirm_trust` with `remember`; `update_project` neither sets nor clears it, and
removing the project removes it. `pinned` (on a project and on a session) is the user's pin, false until set: by
`update_project` for a project and `set_session_pinned` for a session. It is only a flag for the client to order by;
archiving and resuming leave it alone. `Session.send_mode` is the default send mode of the session's composer for new messages, `now` until the user sets it with `set_session_send_mode` (see "The composer queue"). `Session.locked` is false until the user sets it with `set_session_locked`;
locking an archived session is refused with `session_archived`, while unlocking one stays allowed. It survives reopening
and account switching and does not change ordering. Archive, delete and bulk delete refuse the operation with
`session_locked` (`session`: the locked session id) if the selected session or any session included by its cascade is
locked. Removing a console or project follows the same rule. A project session's completed report is still delivered
while it or its archive group is locked, but it is not automatically archived. The MCP tools cannot change the lock.
Changing a lock while any archive or delete operation is in progress is refused with `session_lock_busy`; retry after
that operation finishes. `Project.tags` are the user's free-form labels, used by the client to filter the project list;
there is no tag registry, so the tags in use are the distinct ones across projects. `add_project` and `update_project`
normalise what they are given: each tag is trimmed, the empty ones are dropped, and a tag matching an earlier one
ignoring case is dropped (the first spelling wins). The order is kept, and a tags list never fails validation.
`Project.description` is the user's own free text on what the project is for, read by agent sessions through the MCP
tools. New or changed text is trimmed, with blank as none, and limited to 2,000 Unicode scalar values. A new explicit
`Project.name` or a changed name is trimmed and limited to 100 Unicode scalar values. Neither field is truncated. An
unchanged legacy value keeps its stored text, including surrounding whitespace and overlong content; equality is
compared after trimming. Directory-derived names and configuration imports preserve text beyond these editing limits.
Timestamps are epoch milliseconds (the UI formats them). `Settings` is the app-wide user settings the daemon stores,
plus the account list — already a record that grows without a new request shape or a new event for every addition, which
is where `accounts` belongs too. `auto_pull_repositories` (default `false`) governs step 5 below: off, the periodic
check still fetches the remote and reports how far ahead or behind the branch is, but never moves it; on, a branch that
is behind and can fast-forward is fast-forwarded. It never pushes, and it never merges non-fast-forward. Turning it on
also fast-forwards straight away, without waiting for the next check — see "Fast-forwarding when the setting is turned
on" below.
`resume_sessions_on_start` (default `false`) is the application-wide choice to bring back, when the daemon starts, every
session that is interrupted then: the ones the previous run ended (with a quit, a termination signal or a crash) and
any interrupted earlier, by an earlier run or by a resume that failed. The setting is read once at start, after every
session left behind has been marked interrupted, and the sessions are listed then; each is resumed as a
`resume_session` request would (including a conversation proven gone, which is skipped and left interrupted), at most
three at a time and each start 400 ms after the previous one, owners before the sessions bound to them. A resume that
fails is logged and leaves the session interrupted; no client is told, and it is tried again at the next start. Changing
the setting later resumes nothing until the next start. A client may learn it from `snapshot.settings` and
`settings_updated` like any other setting.
`keep_awake` (default `false`, Prevent sleep) is the application-wide choice for the daemon to keep the machine it runs
on awake, and `keep_awake_when` (`always` or `working`, default `working`) says when: `always` for as long as the
setting is on, `working` only while some session, in any console or project, is at work, which is a session shown as
`starting`, `working` or `dormant`, or `idle` with a `background_tasks` entry that is not `standing` (a session waiting for the user is not
at work). The daemon holds from its start, with no client connected, and releases at once when the answer turns false;
the system releases a hold with the process. What it holds is the system's idle sleep and, where the host ties the two
together, its idle display sleep: on macOS the IOKit assertions `PreventUserIdleDisplaySleep` and
`PreventUserIdleSystemSleep`, on Windows a power request for the system and, best effort, the display (a session with no
display refuses that part, and the system alone still counts as held), on Linux a logind inhibitor lock on idle (`idle`,
`block`, so a suspend the user asks for or a closed lid still sleeps the machine) taken over the system bus and, when a
session bus has a screen saver service (`org.freedesktop.ScreenSaver`), an inhibition of it as well, whose failure is
ignored. Every hold is named "Octoboard is keeping the computer awake". Only a host that can hold
offers the setting (`snapshot.host.keep_awake`); elsewhere the values are stored and do nothing. When the host refuses
the hold the daemon logs it and holds nothing, and does not ask again until the answer has gone false and true again.
Whether it holds now is `snapshot.keep_awake_held`, kept current by `keep_awake_held_updated`. Both settings are carried
by configuration export and import in the General section, built and applied by the daemon whether or not the
importing host can hold, and are read and changed by a console session's settings tools.
`auto_close_idle_shell_terminals` (default `false`) is the application-wide choice for a client to close idle shell
terminals when the user explicitly closes their project's Terminal panel. Running programs stay open. The client
sends `close_shell_terminal` with `only_if_idle: true` for the project's terminals present at the close; the daemon
checks their live process state. Switching projects, resizing the window, hiding a hover preview, navigating to the
archive, disconnecting and unmounting do not trigger cleanup. An exited terminal may be closed too. This choice is
stored by the daemon, carried by configuration export and import, and read and changed by a console session's
settings tools. Turning it on does not close anything at once.

`auto_delete_unresumable_archives` (default `true`) governs the daemon's automatic deletion of archived sessions whose
conversation record is proven gone, which takes a witness as for `conversation_unresumable` (see `resume_session`), so a record missing under a CLI version never seen writing records deletes nothing: while it is `false` that scan deletes nothing. The scan reads it when it starts and
again before each delete, so a change needs no restart and takes hold mid-scan. It does not affect `resume_session`
refusing a session whose conversation is gone (`conversation_unresumable`). `auto_approve_session_requests` (default
`false`) makes a `request_session` call that passed every check made before the user is asked be approved at once,
through the same carrying out as an approval from the dialog: no `session_request` is broadcast and the session raises
no hand, so no window shows a dialog. The session started, the transfer of branches, the result and the outcome message
are as for an approval, except that the opening prompt of the new session and the result's note say Octoboard approved
the request automatically under this setting rather than the user. A request already waiting when the setting is turned
on stays in its dialog. While an earlier approval of the same session is being carried out, a further call is refused as
before, and an automatic request takes the place of a request the session has waiting. Only a client changes it: the
settings tools of the MCP server neither read nor write it, so an agent cannot turn it on. A full configuration export
carries it and an import that applies the settings sets it, like the other portable settings.
`auto_approve_resume_requests` (default `false`) is the same for a `request_resume_session` call, independently of
`auto_approve_session_requests`: either can be on while the other is off. An automatic approval under it is worded in
the outcome as the user's choice to have resume requests approved without asking, and it is as out of an agent's reach
as the other one, and a full configuration export carries it as that one does. `auto_approve_branch_claims` (likewise,
default `false`) is the same for a `claim_branches` call, worded in the outcome as the user's choice to have claims on
branches approved without asking. `auto_approve_extension_changes` (likewise, default `false`) is the same for a
console session's calls of the extension library tools that write (`add_extension_marketplace`,
`remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`,
`set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules`): while it is off each such call is a
`session_request` of the action named like the tool, and while it is on the operation runs at once, as for the
scheduled task changes below. `auto_approve_account_switches` (default
`false`) is the same for a parent's `switch_session_account` call, and `auto_approve_handoffs` (likewise) for its
`handoff_session` call, and `auto_approve_scheduled_task_changes` (likewise, default `false`) for the calls of a console
session or a project coordinator to the scheduled task tools that write (`create_scheduled_task`,
`update_scheduled_task`, `set_scheduled_task_enabled`, `delete_scheduled_task`, `run_scheduled_task`), each independent
of the others. While its setting is off such a call is a request like `request_session`'s: it waits for the user's
answer and is shown to the user as a `session_request` (`switch`, `handoff`, or the scheduled task action named like the
tool). While it is on, the call runs the operation at once: no `session_request` is broadcast, the session raises no
hand, and the operation finishes on a task of its own, so a call cancelled meanwhile does not interrupt it (when the
call is gone by the end, the outcome is written into the caller's session as a message). A waiting request of the same
kind for the same session (for a scheduled task tool, of the same tool for the same task; a create names no task and
withdraws nothing) is withdrawn first. Each is read once when the call is made, is as out of an agent's reach as the other approvals, and is
carried by a full configuration export as they are. `auto_select_account` (default `false`) makes a session started by
`open_session`, `request_session` or `handoff_session` whose account was left out run on the account of that session's
agent whose weekly quota resets soonest. An account is a candidate only when it can still open
a session: a 5-hour, account-wide weekly, or credit-period window that is used up drops the whole account, and a reading
taken under another directory does not count; nor does a disabled account (`set_account_disabled`), an account found not
logged in (see `account_not_signed_in`) or an account whose sharing change is running. Among those accounts, the window
that ranks is an account-wide weekly window, or a credit period of about a week (`window_minutes` from 6 to 8 days). A
model's own window, a 5-hour window and a monthly credit period do not rank. `used_percent` must be finite and
below 100, and the reset must be strictly ahead; a reset that has passed or is missing does not rank. Candidates are
taken in the user's saved account order for the agent (`reorder_accounts`), the session dialog's; accounts it does not
name follow, the default account ahead of the stored accounts in the order they are kept. Soonest reset wins, so quota
about to reset is spent first; a larger remainder breaks a tie, and an earlier candidate wins one that is still tied.
The inherited account is resolved as follows: in the caller's own console, the caller's own
account when it is the same agent and that account can open the session, otherwise the project's for the agent, else the
console's; in another console, the project's, else the console's, with no fall-back to the caller; a handoff's session
is always in the caller's own console. Agents may read and
change the setting. A configuration export that includes the accounts carries it (in `accounts.agent_settings`).

For a new session from `open_session` (the request or the tool), `request_session` or `handoff_session` with automatic
selection on and no explicit account, the preferred agent is tried first: its weekly pick, then the inherited account
above, then its first usable account in the candidate order above. Accounts with no quota reading remain usable. If no
account works and no agent was explicitly named, other installed agents on the added list are tried in that list's
order, using each agent's weekly, inherited and first-usable account order. An undecided added list uses the built-in
agent order. An explicit agent restricts selection to that agent; an explicit account preserves both agent and account.
A resume, account switch or handoff never falls back to another agent. Unspecified model and effort inherit the final
agent's settings. Quick create fails only after this search finds no usable choice. These rules also apply to
`request_session` in another console.

`ask_questions_as_choices` (default `true`) is whether the instructions every session is launched with ask it to put
each question that needs the user's decision or answer as options to pick from (through the agent's own tool for it:
Claude Code's `AskUserQuestion` and Grok Build's `ask_user_question` are named, Codex is told generically), and
otherwise as numbered questions with lettered options at the end of its reply; a question that only lacks information,
with no options to offer, goes to that numbered list rather than into the tool. A project session is given this in its
role text, a console session in its instruction file. Both are fixed when the session is launched, as the development
rule is: a change reaches only sessions begun afterwards, and a console's file, rewritten at every launch, follows at
the console session's next launch. It is as out of an agent's reach as the approvals (neither `get_settings` shows it
nor `update_settings` changes it), and a full configuration export carries it as it does them.
`keep_sessions_in_own_project` (default `false`) is whether a project session is kept to its own project, in two
layers. Its git is refused an update of a ref in the repository of another registered project, when the session's own
project is not in that repository too (see `POST /revert-gate/:session`); the daemon reads the setting at every such
update, so a change reaches running sessions at once. Its agent's file-edit tools are refused a path inside another
registered project (see "`octoboardd guard-hook`" below); that guard is injected, with the list of projects it decides
from, only into a project session launched while the setting is on, so a change reaches only sessions launched
afterwards, and a project registered after a session started is not in its list. A console session is not affected. It
is as out of an agent's reach as the approvals (neither `get_settings` shows it nor `update_settings` changes it), and a
full configuration export carries it as it does them.
`memory_enabled` (default `false`) is whether Octoboard's memory is on. While it is on, sessions are offered the memory
tools (see "The tools of each role"), a console session's instruction file and a project session's role description
carry the memory's index, and each launch turns the agent's own memory off where one launch can (`ProviderInfo.native_memory`
`switchable`); an agent whose memory no launch can turn off (`unswitchable`) keeps it as the agent and the user set it,
and a client names both kinds beside the setting. A daemon that predates `native_memory` sends none, and a client then
names no agent there. While it is off, no session is offered the memory tools, a memory tool called anyway is refused
with prose saying the memory is turned off, neither text says anything of a memory, and no launch touches the agent's own
memory. The launch-time effects follow the value at each launch (the MCP server is told it as `--memory`), so a change
reaches only sessions launched afterwards; the refusal follows it at the time of the call. Turning it off deletes
nothing, and the memory requests (`list_memories` and the rest, `list_orphaned_memories`, `delete_orphaned_memory`,
`delete_orphaned_memories`, `delete_project`'s `delete_memory`) work whatever it says. `get_settings` shows it and `update_settings` changes it, as
the agents' settings tools may: it belongs to Settings' Memory section. A configuration export does not carry it.
`interface_language` is the tag of the interface language, which a client reports in `update_settings` when the user
picks one in Settings, and also on connecting when the daemon holds none yet (never otherwise). There is one value,
shared by every client: each shows it as soon as it connects and whenever a `settings_updated` brings a new one (keeping
a copy only to render in before it has connected), so a change from any client, or from a console session, switches
every window; a tag a client does not offer leaves that client in the language it has. It is `null` until one is
reported. While a language is held and it is not English (any `en` tag), the instructions every session is launched with
name it and ask the session to talk to the user in it: replies, questions, reports and pages meant for the user, and the
titles it gives sessions, unless the user writes in another language or asks for one, or the project's or the user's own
instructions say which to use; what it writes into a project follows that project's conventions instead. Nothing is
added otherwise: sessions already follow the language the user writes in. A project session is given the section in its
role text, a console session in its instruction file after the guidance on asking and before the user's own section;
both are fixed when the session is launched like the settings above, so a change of the language reaches only sessions
begun afterwards. Every `title` argument (`open_session`, `handoff_session`, `rename_session`, `request_session` and
`request_resume_session`) keeps the same static description: the language of a name is the one the section names where
the session has one, else the one the user writes in. A console session reads and changes it through the MCP settings
tools (`get_settings`, `update_settings`), held to the same offered tags. A configuration export that includes the
application settings carries it, and an import that applies them sets it when this build offers the tag. A settings key
the daemon does not know is ignored on import.
`auto_start_quota_windows` (default `false`) is whether the daemon starts a
usage window that has reset but not begun counting; see "Account quotas" below. Agents cannot read or change it, as it
spends the user's quota. A configuration export that includes the accounts carries it.
`GitStatus` is one project's live git state, derived from its working directory on request and never stored; see
"Daemon behaviour, per project" below for how it is built. `repository` is `false` when the project's directory is
not a git repository, and every other field is then at its empty value. `branch` is the branch name, the short
commit id when `detached`, or `null` when it cannot be read (an empty repository with no commit yet, or a failed
read). `upstream` is the configured upstream ref (e.g. `origin/main`), `null` when the branch has none — which is
also when `ahead` and `behind` are meaningless and both `0`. `activity` is `checking` while the remote is being
contacted and the status read, `pulling` while the branch is being fast-forwarded, and `idle` otherwise; it is a
tri-state rather than a boolean because the client words the two in-flight phases differently. `error` is the
verbatim, untranslatable `git` or operating-system message from the last failed step, cleared only by that same step
succeeding again — a fetch that fails does not stop the local read, so a status can carry both an error and usable
numbers. A step that runs past `GIT_COMMAND_TIMEOUT` produces neither: its message says only that it did not finish
in time. `error_code` is the code of the failure `error` describes, for a client to word it itself, and is left out
for every failure but one: `binary_not_found`, when no step could run because the user's `git` cannot be found (see
"Git environment"), whose `binary` is always `git`. Such a failure is also cleared by a local re-read of the branch
header that succeeds, which has just run `git`.

### Switching a session whose turn hit the usage limit

`auto_switch_on_usage_limit` (default `false`) has the daemon switch a
session to another account of its agent by itself when the session's turn stopped because its account reached the plan's
usage limit, with the switch `switch_session_account` makes (the conversation comes along, and the turn the limit
stopped is continued). It is off by default because it ends the session's process and spends another account's quota
without asking. It governs only this: `auto_select_account` decides how a new session picks its account, and
`auto_approve_account_switches` whether an agent's request for a switch asks the user. An agent cannot read or change
it, as it cannot the approvals; a configuration export that includes the accounts carries it.

- **Trigger.** The end of a turn that failed (Claude Code's and Grok Build's `StopFailure`, a Codex turn found failed in
  its rollout), and only when the session's conversation record then says the turn stopped on the usage limit; a quota
  reading never triggers it, and a session is never switched because its account reads as used up, `working` or `idle`.
  The record is read again for a few seconds when it does not say so yet, since an agent may report the failed turn
  before it writes why; that wait is made before the switch takes its claim, so a failed turn that did not stop on the
  limit (an overload, a network error) never shows the session as switching. The record is read once more under the
  claim, before the process is ended. Each such turn is its own trigger: no wait is kept between switches.
- **Which sessions.** One with a process that is `working` or `idle`, with no launch, resume or switch claim on it,
  not shown as `waiting_user` by any route (a request's hand, a prompt on the terminal, a dialog of the agent) and not
  `dormant`, still on the account that hit the limit, and with no sharing change running on either account. An agent's
  usage-limit dialog (Grok Build's, which is up when its turn stops on the limit) is not a wait that counts: ending it
  is the point of the switch. What is found otherwise under the claim is refused with the session as it was, and tells
  nobody.
- **Which account.** The one a new session would be given while `auto_select_account` is on (the weekly pick described
  above) but never the account the session is on, nor one it was switched off for a limit in the last 30 minutes. An
  account is skipped when it is clearly unusable: its quota is used up, it is turned off, it is not logged in, a
  sharing change is running on it, it is not one of the agent's, or its quota cannot be read now or has not been read
  yet (the reading's last attempt failed, or none is held). No minimum of quota left is asked. When none qualifies,
  nothing is switched.
- **Success.** The session is relaunched with one prompt that tells it of the switch and carries on with the stopped
  turn, so it opens no turn of its own to be reported on; its parent, if it has one, is written a message (kept for its
  resume while it is interrupted), and the user is sent a `session_notice` with code `account_switched_automatically`.
  The session's `switching_account` is set meanwhile, as for any switch.
- **Failure.** A failure before the session's process was ended, or while a process that did not stop in time may still
  run (`session_did_not_stop`), leaves the session as it was and is only logged. A failure after the daemon had stopped
  the process (a sharing change begun meanwhile, a conversation copy that fails, a relaunch that fails or does not come
  up) is undone by the daemon: it relaunches the session on the account it had, without a prompt, and tells nobody. If
  another claim holds the session (a transfer of branches, a binding change), it waits for that claim to end, for up to
  15 seconds, before giving up. The process either relaunch starts is watched for the first seconds: one that ends
  within them is the outcome of that operation, and its parent is not also told that it "ended on its own". A switch
  someone asked for does not watch its process this way: if its relaunch ends on its own, the parent is told. Only when
  the restore fails too is the user sent a `session_notice` with code `account_switch_automatically_failed` and the
  parent written a message, kept like the one for a success; the session is then `interrupted` on its own account, and
  there is nothing to retry. A process that had exited by itself before the stop is not the switch's: it is neither
  restored nor reported. A failure for a session the user archived or deleted meanwhile is neither told nor logged.

### Agent availability

`AgentAvailability` is one agent's availability and what its default account currently resolves to, derived once per
daemon start from one login-shell snapshot — the same kind a launch takes — and held in memory, never in `Settings`:
it is written only by this determination, never by the user's own updates. `availability` has three states:
`not_determined` (what every run of the daemon begins with, for every agent, until the snapshot lands),
`available` (the agent's binary resolved on the snapshot's `PATH`) and `unavailable` (it did not). "No agent
available" is `unavailable` found on every agent, never `not_determined` on any of them — the two must not be
conflated, since the latter means nothing has been checked yet, not that nothing was found.

`default_account_dir` is the directory the agent's default account currently resolves to: the directory its own
variable (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`) is exported to in that same snapshot, else the agent's own
usual default (see "Agent config directories" in `docs/product/consoles.md`) under the snapshot's own
`HOME`. For Grok Build this is the *source* home a session's per-session home would be built from, never the
per-session home itself, which is Octoboard's own and exists only for the duration of a process. It is `null`
exactly while `availability` is `not_determined` — there is nothing to show yet, and this is what makes the
not-yet-determined state representable on the wire rather than implied by an absent field.

Determining this creates or removes no account: the default account exists for every agent by construction (it pins
nothing), so nothing here mints one, and a snapshot that does not complete — any of the three ways `env_shell`'s own
snapshot can fail — leaves every agent exactly as it started, `not_determined`, rather than being read as a failure
of the daemon's own start or as every agent being unavailable.

`open_session` refuses with `agent_not_available` when the session's resolved agent is `unavailable`; it refuses
nothing while that agent is still `not_determined`, since the launch's own refusal of a missing binary already
covers a binary that turns out not to be there. The console session's own `open_session` tool is refused through
the same path, as a tool error carrying the same reason.

`open_session` also refuses with `agent_not_added` when the session's resolved agent is not on `Settings.added_agents`,
and refuses nothing while that list is undecided (`null`). It is checked in the same place, so `handoff_session`, and
the `open_session` and `request_session` tools (before the user is asked and again on approval), are refused the same
way. Only a session being opened is checked: a session of an agent removed since keeps running, and resuming, restarting
or reopening it is never refused for this.

`open_session` also refuses with `account_disabled` when the account it resolves to, named or inherited, is turned off
(`set_account_disabled`). It is checked in the same place, whatever the quota says, so
`handoff_session`, and the `open_session` and `request_session` tools, are refused the same way, and
`switch_session_account` checks its target account the same way. Only a session being opened or moved is checked: a
session already on the account keeps running, and resuming, restarting or reopening it is never refused for this.

`open_session` does not refuse an account whose plan quota is used up: a new session opens on it, whatever the origin,
and stops on the usage limit until it resets. Only `switch_session_account` and a handoff's receiving session
(`handoff_session`) refuse such an account with `account_quota_exhausted`, by the reading held at that moment: no fresh
reading is asked for or waited on, and an account not read yet is not refused. Every path that opens a session refuses
with `account_not_signed_in` an account the held reading found not logged in (`quota_not_signed_in`,
`quota_config_dir_missing`), except the user's own `open_session` from a client, which opens it and raises
`account_sign_in_unconfirmed` on the session. Resuming, restarting or reopening a session is not refused for either.

### Agent models

`list_agent_models` is how a dialog learns which models to offer, so that no model name is written into a client.
Each `models` entry is `{id, name, efforts, version?, available?}`: `id` is what Octoboard passes to the agent as its
model (the value of a setting such as `launch.claude.model`), `name` is what to show, `version` (left out where unknown)
is the concrete model an alias currently stands for ("Opus 5.5"), `available` (left out where unknown, `false` when the
account cannot use the model, which the agent would refuse; a client still lets it be chosen, as a setting may be stored
for later) says whether the account can use it, and `efforts` is the reasoning-effort levels to offer
for it, in the agent's own spelling. It is never unknown: it is the model's own levels, in the catalogue's order, where
its catalogue entry gives them, else the agent's whole measured level set (Claude Code `low`, `medium`, `high`, `xhigh`,
`max`; Codex those and `ultra`; Grok Build `low`, `medium`, `high`, `xhigh`), which is safe because levels, unlike model
names, are not versioned. `[]` means the model takes none. A client offers exactly the levels listed. Because the
fallback is per agent rather than per model, and a catalogue can be incomplete, a listed level is one to offer, not a
promise: the agent can still refuse a level this model does not advertise, or quietly lower it (Claude Code lowers one
its resolved model does not support, so for it an entry is a level accepted, not one honoured).

Per agent (the measured CLI facts are in `docs/agent-cli-reference.md`, "Model and reasoning effort" under each agent's
section, "Claude Code", "Codex" and "Grok Build"):

- **Claude Code** is always answered, with no subprocess: `fable`, `opus`, `sonnet`, `haiku`, best first, each resolved
  by Claude Code itself to the newest model of its family. The account's catalogue, which Claude Code caches on disk
  (see `docs/agent-cli-reference.md`, "Discovering models" under "Claude Code"), supplies each entry's `version`,
  `available` and `efforts` (`low`, `medium`, `high`, `xhigh`, `max` where it has none); with no catalogue to read, the
  four are still listed with those two fields left out. The retired `best` alias is not listed, and a stored `best` is
  read as no model.
- **Codex** runs `codex debug models` and keeps the entries whose `visibility` is `list`, by ascending `priority`;
  `id` is the `slug`, `name` the `display_name`, `efforts` the `supported_reasoning_levels` (the agent's set when the
  entry has none that can be read; an empty array is none).
- **Grok Build** runs `grok models` and takes the ids it prints, in its order; `name` and `efforts` come from the
  `models_cache.json` that command refreshes in the account's home, and an id the file does not know, or no readable
  file, gives the id as its name and Grok's set of efforts (an entry saying `supports_reasoning_effort: false` gives
  none). A model the file marks hidden is dropped, and if that drops every printed id the output counts as unreadable.

`default_model` (left out where the agent's own default applies) is what an unset model resolves to at account level,
and `default_model_source` says how: `configured` when Claude Code's own account-level configuration names a model, and
`best_available` when Octoboard chose it. Both are left out together. For Claude Code the configured model is the raw
string of `ANTHROPIC_MODEL` in the login-shell snapshot, else `ANTHROPIC_MODEL` in the `env` block of a settings file,
else the `model` of a settings file; of the files the managed settings (`managed-settings.json` and
`managed-settings.d/*.json` under `/Library/Application Support/ClaudeCode` on macOS, `/etc/claude-code` on Linux)
outrank the user's `settings.json` in the account's configuration directory. Otherwise it is the first listed model with
`available: true`. It is left out for Codex and Grok Build and when nothing is known to be usable. A client shows an
unset picker as resolving to it (the `version` when it is a listed alias), and as `Best available` only for
`best_available`. At launch a Claude Code session whose model is unset at every level gets `--model` with the first
usable alias, unless Claude Code's own configuration names a model, the project's `.claude/settings.json` and
`.claude/settings.local.json` in the session's working directory included: nothing is passed then and Claude Code
applies it. The project's files are known only at launch, so the model such a session runs can differ from the
`default_model` a picker showed. A managed `availableModels` allowlist is not read: a session launched with a model it
excludes is refused by Claude Code. Wherever this document says an unset model means the agent's own default, for Claude
Code's model it means this.

A catalogue belongs to an account, so the command runs in the environment a session of that account would get: the
login-shell snapshot, with the agent's configuration-directory variable (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
`GROK_HOME`) set to the account's directory when `account` names one, and left as the snapshot has it for the default
account.

The answer of Codex and Grok Build is cached in the daemon per agent and configuration directory, so two accounts never
share one: a list that was read for ten minutes, a failure for thirty seconds (long enough that reopening a dialog does
not wait out a timeout again, short enough that a login completed meanwhile is seen at once). Claude Code's answer is
two small file reads and is made afresh each time, so that `default_model` never lags behind the account's files.

When there is no list, `models` is empty and `unavailable` says why; the request still succeeds, so a form that asked
stays usable. A client shows the reason and falls back to the agent's own default or a free-text field.

| `code` | `params` | Meaning |
|---|---|---|
| `models_binary_not_found` | `binary` | The agent's binary does not resolve on the login shell's `PATH` |
| `models_shell_environment_failed` | `detail` | The login-shell snapshot the command runs in could not be taken |
| `models_timed_out` | `agent` | The command did not finish within 15 seconds |
| `models_command_failed` | `agent`, `detail` | The command could not be run, exited non-zero, printed more than 8 MiB, or was not run because the account's configuration directory does not exist; `detail` is the exit status and the last line of the first 4 KiB it wrote to stderr (which can end mid-line), or the reason it could not be run or kept running, such as `produced more than … bytes of output` |
| `models_unreadable_output` | `agent` | The command succeeded but printed no model that could be read |

### Account quotas

An `AccountQuota` is how much of one account's plan the agent's own CLI says is used. The daemon asks the CLI itself and
never uses a credential or calls a server of its own; the only thing it takes from the CLI's sign-in record is the
account's email (see `email` below). The one exception is OpenCode Go, whose CLI has no usage command: the daemon sends
the Go key from OpenCode's own `auth.json`, over HTTPS and to the vendor's documented usage endpoint alone, never storing,
logging or serving it (`apps/daemon/src/adapter/opencode/quota.rs`). It runs the CLI the way a session of the account would be run:
the login-shell snapshot, the agent's configuration-directory variable set to the account's directory (left as the
shell has it for the default account), and the home directory as working directory. The exception is that MCP servers,
plugins and hooks are left out where the CLI allows it without changing the sign-in (see "Plan quota" in
`docs/agent-cli-reference.md`).
The commands and the replies they give are in that section too. The readings are runtime state: held in
memory, never stored, never part of `get_settings` or an exported configuration.

```
AccountQuota { agent, account, fetched_at, plan, email, windows: [QuotaWindow], unavailable, reset_credits? }
QuotaWindow  { kind, label, used_percent, resets_at, window_minutes }
ResetCredits { available_count, credits: [ResetCredit] | null }
ResetCredit  { id, title, description, granted_at, expires_at }
```

- `account` is the account's id, `null` for the agent's default account. There is one entry per account of every
  available agent, the default account included, ordered by agent and then account with the default account first.
- `fetched_at` and `resets_at` are milliseconds since the epoch. `plan` is the plan as the agent names it (`max`,
  `plus`, `SuperGrok`), null when it does not say.
- `email` is the address the account is signed in with, read from the CLI's own sign-in record with each reading
  (Claude Code's `.claude.json`, the ID token in Codex's `auth.json`, Grok Build's `auth.json`), whether or not the
  quota itself could be read. It is null when the account reads as signed out, its configuration directory is missing,
  the record cannot be read or names no single address, or, for the default account, the login-shell snapshot could
  not be taken. A failed attempt that keeps the last good `windows` carries its own `email`, not the earlier one. The
  email is never logged or put in an error, and `list_agents` does not pass it to sessions.
- `kind` is `session` (the five-hour window), `weekly`, `weekly_model` (a weekly window of the one model or plan `label`
  names), `session_model` (a five-hour window of the one model or plan `label` names), `monthly_model` (a monthly window
  of the one model or plan `label` names) or `credit_period` (a pool of credits over a billing period). A provider's
  descriptor lists the kinds it reports (`quota_windows.kinds`), which is the single source of which provider has
  which; for instance Claude Code reports `session`, `weekly` and `weekly_model` per model, OpenCode Go a
  `session_model`, `weekly_model` and `monthly_model` all labelled "OpenCode Go", and Copilot's descriptor names its credit pool "Plan". A client that does
  not know a kind leaves the window out.
  A model's own windows come model by model in the order served: a model's `session_model`, then its `weekly_model`,
  then its `monthly_model`.
  `used_percent` is used, not remaining, normally 0 to 100 (a value above 100 is passed on as the agent gives it).
  `window_minutes` is the window's length where it is known; a Grok `credit_period`'s is the span of its current
  period.
- `reset_credits` is present only on a Codex account that has a rate limit reset credit it can use (`available_count`
  above zero), and is left out otherwise, so no other agent carries it. `credits` lists the credits whose status is
  `available`, in the order they would be used (the one that expires first, a credit that never expires last), each with
  Codex's own `title` and `description` (null when it gives none), `granted_at` (null when Codex gives none) and
  `expires_at` (null: never expires), in milliseconds since the epoch; it is null when Codex gave only the count, and
  may hold fewer entries than `available_count`. A reply whose field cannot be read gives no `reset_credits` and never
  fails the reading. A failed later attempt keeps the last good `reset_credits` along with the windows. A
  `use_reset_credit` that came back `reset` takes the credit out of the held reading (all of `credits`, when none
  was named) and broadcasts `account_quotas_updated` before `reset_credit_used` is sent; the reading that follows says
  what is left.
- A provider whose `quota_windows.kinds` is empty is one Octoboard reads no plan quota for. Its accounts are polled on
  the same occasions as any other, but the reading is of their sign-in alone, from the provider's own record of it or a
  short query of its CLI (never a credential): `plan` null, `windows` empty, `email` when the record gives one and the
  account reads as signed in, and `unavailable` the `quota_not_signed_in` or `quota_config_dir_missing` state when it is
  signed out. A provider that cannot tell whether the account is signed in has `unavailable` null, as a failed reading
  says nothing about the sign-in, so `unavailable` null with no `windows` is not "signed in" for such a provider. A
  client tells "no quota" from `quota_windows.kinds`, never from the reading, and draws no usage for it. Everything
  that follows a reading's sign-in state (`account_not_signed_in`, automatic selection, `can_open` in `list_agents`)
  follows this reading as it does a quota one; a provider with a quota reading takes its sign-in state from that.
- `windows` is empty while the account has never been read successfully. When a later attempt fails, the last good
  `windows`, `plan` and `fetched_at` are kept and `unavailable` is set beside them, so a client can show them as stale;
  the next success clears it. A reading that cannot be taken or read is a state of that account only: the agents mark
  these calls experimental, so nothing else is affected by it.

| `code` | `params` | Meaning |
|---|---|---|
| `quota_binary_not_found` | `binary` | The agent's binary does not resolve on the login shell's `PATH` |
| `quota_shell_environment_failed` | `detail` | The login-shell snapshot the command runs in could not be taken |
| `quota_timed_out` | `agent` | The command gave no reply within 60 seconds |
| `quota_command_failed` | `agent`, `detail` | The command could not be run, ended without replying, printed more than 8 MiB, or answered the request with an error; `detail` is the exit status and the last line of the first 4 KiB it wrote to stderr, or the error's message, followed by `: ` and its `data` when that is a different string |
| `quota_unreadable_reply` | `agent` | The command replied, but not in a shape that holds a quota window |
| `quota_no_windows` | `agent` | The command replied and the account has no quota windows to report (an account without a subscription, say) |
| `quota_config_dir_missing` | `agent`, `dir` | The account's config directory does not exist: found before anything is run for an account with a config directory (Claude Code and Grok Build would create it, empty, and call it not signed in), and for the default Codex account from Codex's own refusal of a `CODEX_HOME` that does not exist. A state, not a failure; logging in creates the directory |
| `quota_not_signed_in` | `agent` | The directory exists and the agent is not signed in there: Claude Code's `initialize` reply says `account.tokenSource` is `none` (its usage reply alone cannot tell, an account without a subscription answers the same), Codex's and Grok Build's quota request is refused with an "authentication required" error, or Grok Build's with an error whose `data` says "Invalid or expired credentials" (a stored sign-in that has expired). A state, not a failure |

The last two are states of the account: they replace any windows the account held, do not stretch the wait before the
next attempt, and are read again soon after the account's login ends: any end marks the reading due, so the poller takes it on its next look (within about 15 seconds), and a success also starts a read at once. A reply that matches none of the
signals stays one of the failures above.

Readings are kept per agent, account and configuration directory, so an account pointed at another directory never
inherits the old one's. `delete_account`, and `update_account` when it changes the directory, drop the account's reading
at once (a rename keeps it), and a reading still running for it is discarded when it lands. A reading is also dropped
when its account is no longer one of those the poller covers. A background poller started with the daemon reads every
account of every available agent about every five minutes, four CLIs at a time across the whole daemon. It leaves out an
account that is turned off (`set_account_disabled`) unless a session with a process is running on it (the rail's quota
indicator and the automatic account switch need its reading), and its next look drops the reading of one left with no
such session. A refresh asked for by a session (`list_agents`' `refresh`) never reads a turned-off account. An account
whose reading fails is tried again after twice, four times and then eight times that interval (an account that is not
signed in, or that the CLI has no quota to report for, is not backed off), and a reading still running is never started
twice. A newly created account, or an agent found available after the daemon's start, is read within the poller's next
look, which comes every fifteen seconds; an account turned back on is read at once and starts afresh with no failures.
`refresh_account_quotas` runs the same path on request for a client that wants fresher data when it opens a view: it
reads what is due, and an account that is not signed in or has no quota to report once its last attempt is 30 seconds
old, so asking on every open costs next to nothing. Every change to the list is broadcast whole as
`account_quotas_updated`.

While `auto_start_quota_windows` is on, a successful reading that shows a window with no `resets_at` (one that has
reset but not begun counting), other than a model's own window, is followed by a kick, unless the account is
disabled (`set_account_disabled`; the default account included): one one-word request on that account, with the agent's cheapest model at its lowest effort (see "Starting a quota window" in
`docs/agent-cli-reference.md`), and then a reading of the account again. The kick and that reading run in the
background, so the refresh that found the window returns without waiting for them. A kick holds the account's claim, so
a refresh that finds the account claimed leaves it alone, and takes one of the four CLI slots; a login that ends drops
the claim all the same, so the account can then be read while a kick still runs. A window is kicked once per episode,
which ends only when a reading shows that window with a `resets_at` again: a window still without one after a kick, or
whose kick failed (logged, not retried), is not kicked again. The episodes are runtime state like the readings, dropped
with them, and a daemon restart starts them afresh. Turning the setting on kicks the accounts whose held readings call
for it at once, and so does turning a disabled account back on.

### Account MCP inventory

An `AccountMcpInventory` is what an account's agent reports of its MCP servers and connectors, read on request
(`read_account_mcp_inventory`) and never held or broadcast by the daemon. Codex is asked through `codex app-server`
(`mcpServerStatus/list` and `app/installed` after `account/read`, then, in a second app server, `app/read` for the
installed Apps' names and plugins), run as an account's quota reading is but
with Apps and plugins left on, and, for a non-default account, with its own store for MCP sign-ins so that the
default account's keychain sign-ins are not reported as its own; `codex mcp list --json`, asked first, names the servers
turned off, which are left out, as are servers `mcpServerStatus/list` itself reports with a `runtimeStatus` of `disabled`. Claude Code is asked with `claude auth status` and
`claude mcp list`. Grok Build is asked with `grok mcp list --json` (the servers configured in the account's `config.toml`,
disabled ones left out) and `grok mcp doctor --json` (which starts each enabled server and reports its checks), both run
under the account's `GROK_HOME` and answered in-process, never through a leader; Grok has no platform connectors to list
and no command to sign in to a server, so its `connectors` are empty and every `oauth_sign_in` false. A reading never
writes the account's configuration, and a state value the agent reports that
Octoboard does not know is `unknown` rather than a failed reading.

- `agent`, `account` (an account id, null for the default account), `read_at` (milliseconds since the epoch).
- `connectors`: `PlatformConnector` entries for what the agent's platform hosts for the account (Claude's claude.ai
  connectors, Codex's Apps): `id` (the agent's own), `name`, `state` (`connected`, `not_connected`, `unknown`) and
  `plugins` (the names of the plugins that bring it, Codex only; empty for Claude Code and Grok Build). Codex lists every App the account
  has installed, in Codex's order: `connected` when turned on and callable, `not_connected` when turned off, `unknown`
  otherwise.
- `servers`: `LocalMcpServer` entries for the MCP servers configured for the account, whether by the user or by a
  plugin (Codex's `codex_apps` server is not one, its Apps being the connectors, and neither is a server Codex reports as disabled): `name`; `origin` (the URL of a remote
  server, null for a local command); `plugin` (the plugin that brings it, null otherwise); `sign_in` (`signed_in`,
  `needs_sign_in`, `not_needed`, `unknown`); `runtime` (`running`, `failed`, `unknown`; Codex reports a runtime
  state only for a server a session has started, so a Codex server is otherwise `running` when its tools were listed,
  `failed` when listing them failed, and `unknown` else); `runtime_message` (why it failed, when the agent says); `tool_count` (where the agent reports it: Codex, and Grok Build for a server that started); `oauth_sign_in` (whether the
  account signs in to the server with OAuth through the agent's own login command, which Octoboard can run with
  `sign_in_account_mcp_server` and `sign_out_account_mcp_server`: for Codex, true exactly when its `authStatus` is
  `oAuth` or `notLoggedIn`, so a bearer-token server, one that takes no sign-in and a status Octoboard does not know
  are false; always false for Claude Code and Grok Build).
- `unavailable`: null for a reading that was taken, else `{reason, detail}` with the two lists empty. `reason` is
  `not_signed_in`, `cli_missing` (the agent is unavailable or its binary cannot be started), `timed_out` (the CLI
  did not answer in time) or `failed`, whose `detail` says what (the shell environment could not be
  captured, the CLI's last words); `detail` may accompany the others. It is a closed set the client words itself, not a
  coded message.

#### Signing in to an MCP server

`sign_in_account_mcp_server` and `sign_out_account_mcp_server` run the agent's own command for one server under the
account's home, with the launch environment the account's other CLI runs have (the shell snapshot's, the account's
directory exported under the agent's variable for a non-default account and nothing pinned for the default account,
the home directory as working directory). For Codex that is `codex mcp login` and `codex mcp logout` with the server
name after `--`, plus `-c mcp_oauth_credentials_store="file"` for a non-default account only, so that its token lands
in its own home as its sessions' do; the default account keeps Codex's default store, as `codex` in a terminal does.
The CLI opens the browser itself and no input is sent to it. The account's directory is held for the run: a
`set_account_sharing` for the account is refused with `account_in_use` (`signing_in` true) while it runs, a run that
starts while a change of the account's sharing is being carried out waits for the change to end, and a missing
directory fails it; a `delete_account` that moves the directory to the Trash ends the account's runs first, and a
repoint or delete cancels them. One run goes per account and server: a second request for the same action joins it,
the other action is refused with `mcp_server_auth_busy`. A run is not tied to the connection that asked for it: when
that connection closes, the CLI keeps running to its end (the reply is then sent to no one), and a request for the
same action on another connection joins it.

Both are answered with `account_mcp_server_auth_ended` once the CLI has ended, with `outcome` = `{status, detail}`:

- `succeeded`: the CLI exited with status 0 (a sign-out of a server with no stored token does too). `detail` is null.
- `cancelled`: `cancel_account_mcp_sign_in` (or the account's removal) ended the run and killed the CLI's whole
  process session. `detail` is null.
- `timed_out`: the CLI ran past ten minutes (a sign-in) or a minute (a sign-out) and was killed. `detail` is null.
- `failed`: the CLI exited with another status, could not be started, or the account's directory is gone. `detail` is
  the CLI's stderr with escape sequences stripped, each line and the whole trimmed and, past 4096 characters, cut
  to 4095 followed by `…` (several lines are kept, one per line); when stderr is empty, the last line of its
  stdout; else `exited with status N`.

The daemon's exit kills the running CLIs too. The inventory is not read again by the daemon: the client asks for it
once it has the answer.

### Account login

`start_account_login` runs the agent's login flow in the background and `account_login_updated` carries its state,
whole, each time it changes. One login runs per account (`login_already_running`), and a provider whose sign-in takes
one account at a time refuses a second across accounts with the code it declares (Codex, with
`provider.codex.login_busy`). The login of the default account (`account` null) runs with the agent's directory
variable left as the shell has it. `AccountLogin.status`:

- `starting`: the CLI has started and has not said where to authorize.
- `waiting`: the login waits for the user. `authorization_url` is the page to authorize on, and for a device-code flow
  `device_code` the code to confirm there; while `question` is present the login waits on its answer instead (below).
  A login that asks before it has a page is `waiting` with neither a page nor a code, and stays so, with no question
  either, once the question is answered or taken back, until its flow gives a page or ends. `opened_by_agent` is true
  when the CLI opens the page in the browser itself and cannot be stopped from it (Grok Build): the client must not
  open it again, only offer to reopen it. Otherwise the client opens the page.
- `succeeded`: the agent says it is signed in (confirmed, not only the CLI's exit); the account's quota is read at once.
- `failed`: `failure` is a coded message: `login_failed` (`agent`, `detail`: the CLI's last words or the error) or
  `login_not_confirmed` (`agent`: the CLI reported success but the agent still says it is not signed in).
- `cancelled`: ended by `cancel_account_login`.
- `timed_out`: ended by the daemon after ten minutes of waiting (Claude Code has no timeout of its own; Codex's own
  timeout is reported as this too), or after the time the provider's sign-in declares in their place, where its own
  wait lasts longer (a device code with a longer life).

A provider's flow may ask the user a question while it runs. `AccountLogin.question` is present while the login
is `waiting`. Its `id` identifies the provider's question, `params` carries the values named in the wording, and
`message` gives the question in English. The optional `answer_kind` is `secret_text` for a masked input field, or `choice` for one of the
question's `options` (a list of the provider's own ids, in the order to offer them; absent for the other kinds).
An absent `answer_kind` means a yes/no choice. The client uses its own wording for the provider's question and
offers an answer only if it supports the wording and the input kind. For a text question it may offer the login's
authorization page again.

`answer_account_login_question` sends the answer and the question's `id`. A secret answer is a nonempty line of
at most 1024 UTF-8 bytes with no control characters. A choice answer names one of the question's `options`;
any other value is refused with `login_question_not_open`. The daemon gives it to the waiting flow for direct terminal
input. The value is absent from logs, stored state and events. The flow goes on
with it: on to the sign-in, or to an end of its own with its reason as `failure`. The daemon never answers a question
itself, by default or otherwise: a login whose question nobody answers stays where it is until it is cancelled or its
flow ends by itself. The daemon's timeout (the ten minutes, or the time the provider's sign-in declares) is counted
from the start of the login and stands still while a question is open: it goes on with what was left once the question
is answered or taken back. A login waits on one question at a time. A flow that stops waiting for its
answer takes the question back, and the next `account_login_updated` no longer carries it; an answer that arrives as
it does, or whose answer kind does not match the open question, is refused with `login_question_not_open`.

Only `starting` and `waiting` logins are replayed in a `snapshot`'s `account_logins`, with the question one waits on;
an ended one is announced once.
A login that is ended while its CLI still runs (`cancel_account_login`, the daemon's timeout, its exit) kills the
CLI's whole process group, and `cancelled` is announced once the CLI has gone; a CLI that exits by itself is not
followed into what it forked. Deleting an account, or repointing its config directory, ends its running login. The
flows (measured in `docs/agent-cli-reference.md`, "Signing in a config directory without a terminal"):

| Agent | Command | Authorization | Done |
|---|---|---|---|
| Claude Code | `claude auth login`, `CLAUDE_CONFIG_DIR` set, `BROWSER` a script the daemon writes that appends its argument to a file it watches | the URL handed to `BROWSER` (its loopback callback finishes the login) | exit 0, then `claude auth status` says `loggedIn` |
| Codex | `codex app-server`, `account/login/start` `{"type":"chatgpt"}`; the config directory is created first (for the default account, the one the agent resolved) | `authUrl` of the reply | `account/login/completed` with `success`, then `account/read` holds an account; cancelled with `account/login/cancel` |
| Grok Build | `grok login --device-auth`, `GROK_HOME` set | the device page and code printed on stderr; the CLI opens the page itself | exit 0 with `auth.json` in the home |
| Antigravity CLI | `agy` on a private terminal, with `--gemini_dir` naming a private directory and the system credential store available | Google OAuth opens and prints the authorization URL, then asks for the code from the hosted redirect | the CLI reports successful authentication |

### The clean-up before uninstalling

Octoboard's own code writes outside its own directories only where a feature the user turned on needs it, and each such
feature undoes its write when it is turned off. Before Octoboard is uninstalled, all of the daemon's are undone at once
and their features turned off. That is done on the daemon's own machine and never over a client connection: no
request of the control socket lists or clears them, so no browser and no window of another computer can, and no tool of
the MCP server does either. A single item is undone by its own feature's request (`set_account_sharing`), as ever.
It is done by `octoboardd uninstall`, as its first step, run on the machine by its user, and by the desktop
application's local window for the application's own daemon; each asks the running daemon on two routes that take the
launch key alone: see "`POST /system-changes` and `POST /system-changes/clear`" below. What the application around the
daemon has in effect (a desktop application's login entry, command-line link and device keys) is not the daemon's to
list.

### Checked writes

`Settings`, `Console`, `Project` and each `Account` in `Settings.accounts` carry `versions`, an object of path to a
whole number, with an entry for every field a form edits, in every `snapshot` and event that carries the record. A path is
dotted, with a fixed vocabulary:

- `Settings`: `auto_close_idle_shell_terminals`, `auto_pull_repositories`, `auto_delete_unresumable_archives`,
  `auto_approve_session_requests`, `auto_approve_resume_requests`, `auto_approve_branch_claims`, `auto_approve_extension_changes`,
  `auto_approve_account_switches`, `auto_approve_handoffs`, `auto_approve_scheduled_task_changes`, `ask_questions_as_choices`,
  `keep_sessions_in_own_project`, `memory_enabled`,
  `interface_language`, `keep_awake`, `keep_awake_when`, `auto_select_account`, `auto_switch_on_usage_limit`, `auto_start_quota_windows`,
  `default_clone_dir`, `resume_sessions_on_start`, `daemon_update_check`, `daemon_update_channel`, `notify_session_waiting`, `notify_scheduled_task_failed`, `notify_scheduled_task_condition_not_met`, `notify_scheduled_task_started`, `git_workflow.<item>`, `agent_tags.<agent>` and
  `provider_settings.<agent>.<setting>`, for
  every item, registered agent (wire name) and setting that agent declares.
- `Console`: `name`, `default_agent`, `project_session_agent`, `icon`, `console_session_prompt`, `accounts.<agent>`,
  `launch.<agent>.model`, `launch.<agent>.effort`, `launch.<agent>.compatibility.<setting>`,
  `project_session_launch.<agent>.model`, `project_session_launch.<agent>.effort` and
  `project_session_launch.<agent>.compatibility.<setting>`, the last of each for every compatibility switch the agent
  declares.
- `Project`: `name`, `default_agent`, `pinned`, `tags`, `description`, `accounts.<agent>`, `launch.<agent>.model`,
  `launch.<agent>.effort`, `launch.<agent>.compatibility.<setting>` and `git_workflow.<item>`.
- `Account`: `name`, `config_dir`, `disabled` and `share_default_config`.

A field's version advances whenever a publication of the record shows a value other than the last published one, whatever
made the change: a form, a single action (a rename, a pin, `set_provider_setting`, `set_account_disabled`), an agent's
tool or an import. A version is meaningful only within one run of the daemon: they start from the wall clock and only grow, so
while the clock has not moved back between runs, every version read before a restart is behind every one after it and is
refused, as the check compares for equality. Were the clock to move back, a version from an earlier run could equal a
current one and be believed by coincidence. A deleted record keeps its versions.

`update_settings`, `update_console`, `update_project` and `update_account` take `base_versions`, the version of each field
the request changes as the client read it. Absent or empty, the write is not checked, as every other request is not. Given,
every path in it is compared with the current version: a path that is no field of the record (an agent that is not
registered, say) is refused with `unreadable_request`, and if any differs the whole request is refused with
`write_conflict` and nothing is applied. Checked writes are applied one at a time, so two cannot both pass the check,
and a request that has to wait first (for the agent's models, for a sharing account's directory to be let go) is checked
after the wait, right before it is applied. The conflict names the current versions, and a client that shows the
record's current value and lets the user try again conflicts no more. The wait is not held under the lock that
serialises checked writes, so an `update_account` repoint refused by the check after the wait may already have turned
the account's sharing off.

`inspect_configuration` answers with `settings_versions`, the version of every settings field. `import_configuration`
carries it back as `settings_versions`: an import that writes settings (the application settings of the sections it
lists, the default clone directory, the Agent accounts settings of the agents it applies) is refused with
`write_conflict` before anything is created when a settings field it would write has a different version, and each settings write is checked again as it is applied, a conflict then being
reported as that write's failure (`settings_error` or `agent_settings_error`) like any other. Absent means
unchecked.

### Agent CLI versions

`AgentCliStatus` is what the daemon last found out about one agent's installed CLI, held in memory and never stored:
`agent`; `installed_version`, the version of the CLI that starts a session now as `major.minor.patch`, null when the CLI
is not installed or its version could not be told; `install_method`; `latest_version`, `latest_error`, `latest_detail`
and `checked_at` (milliseconds since the epoch, when the check ended); and `update`, an `AgentCliUpdate`, null until an
update ran. The optional `npm_package` names the installed package when the daemon identifies an npm install.
A client asks with `check_agent_clis`, when it shows the versions and on every fresh `snapshot` (the daemon
checks nothing on its own, and a status is replayed in `agent_cli_statuses`); each result is `agent_cli_status_updated`.
Several clients may ask: an agent being checked or updated, or checked or updated within the last 30 seconds, is not checked again.
A check takes the cached login-shell environment; where it cannot be taken (the shell timed out or failed) nothing is sent
for that round, only a warning in the daemon's log, and the client's next request tries again. A check that began before an
update of the same agent started is dropped when it lands, so it never writes the versions from before the update back.

`install_method` is told by where the resolved binary lies once its links are followed, or by a marker file the CLI's
own installer leaves beside it where that installer's directory can have any name, from facts each provider declares
(the directories and marker files of its own installer, its npm packages, its Homebrew formula or cask).
`installed_version` is the default account's: for an agent whose accounts can each run a version of their own (Qwen
Code updates itself per home), it is read from that account's directory, and a launch reads its own account's the
same way:

| `install_method` | The binary lies | Updated by | `latest_version` is read from |
|---|---|---|---|
| `native` | in the CLI's own installer layout (Claude Code `~/.local/share/claude/versions`, `~/.local/bin/claude.exe` on Windows; Codex `~/.codex/packages/standalone`; Grok Build `~/.grok`), or beside its installer's marker file | `<cli> update`, with the CLI's own binary | the CLI's own check where it has one (Grok Build: `grok update --check --json`, `latestVersion`); else its maker's manifest for the daemon's platform where it publishes one (a JSON object over HTTPS, the field the provider names); else the npm registry, `https://registry.npmjs.org/<package>/latest`, when the provider declares a single npm package |
| `npm` | under `node_modules/<package>` of any prefix, for a package the provider declares, a path through pnpm's, Bun's or Yarn's directories excepted | `npm install -g [--prefix <the install's prefix>] <npm_package>@latest`, with the `npm` on the shell's `PATH` | the npm registry for the same package |
| `homebrew` | under `Cellar/<formula>` or `Caskroom/<cask>` of the agent's formula or cask | `brew upgrade [--cask] <name>`, with the `brew` of the install's prefix | `brew info --json=v2`, Homebrew's own record, as its metadata stands |
| `unknown` | anywhere else, or where nothing can be told | not updated | not looked up |

The lookup of the latest version is best-effort and never an `error`: when it fails `latest_version` is null and
`latest_error` is one of `agent_cli_latest_failed` (`latest_detail` is the English text: a network error, a timeout,
what the CLI or `brew` reported) or `agent_cli_latest_unreadable` (the source answered with no version that could be
read). An install that has no source has neither a version nor an error, nor has a native install whose maker publishes
no manifest for the daemon's platform. Only the registry and manifest lookups touch the network, over HTTPS, with a
timeout of 20 seconds; the CLIs' and `brew`'s own reads are bounded the same way. The lookup reaches the registry or the
manifest's host as the user's own network does, best-effort: through the proxy the login-shell environment names
(`HTTPS_PROXY`, `ALL_PROXY`, `HTTP_PROXY`, in either case, in that order; `NO_PROXY` exempts a host; HTTP and SOCKS proxies, `socks://`, `socks4://`, `socks4a://`, `socks5://` and `socks5h://`, work), not the daemon's own
environment, and it trusts the system's certificate store, so a corporate CA that inspects TLS is accepted. It always asks
the public registry: a custom registry set in an `.npmrc` is not read. `latest_detail` is cut to 300 characters like
`update.detail`.

`update_agent_cli` marks `update` as `running` and announces the status; the update is held to ten minutes (`error`
`agent_cli_update_timed_out`, after which what it began may be half done). When it ends the daemon takes the login-shell
environment again, judges the agent's availability again on it (`agent_availability_updated` when the entry changed),
reads the status afresh and announces it once, `update` ended as `succeeded` or `failed` (`error` `agent_cli_update_failed`
with `detail`, one line of the tool's output that says what went wrong, trimmed and cut to 300 characters: for npm, whose failure is a block of lines each starting `npm error` (`npm ERR!` before npm 9), the first line of the last such block that carries anything, its code line such as `npm error code EACCES` (a bare prefix, the pointer to npm's log and the log's path are passed over); for another tool, the last line starting `Error:` or `error:`, as Homebrew's; else the last non-empty line; an update that ended
without a recorded outcome, as when its task panicked, is `agent_cli_update_failed` with the detail `internal error`)
together with the new `installed_version` and `latest_version`. `update` stays on the status, ended, until the next
update starts. A running session keeps the process it has; a session opened afterwards launches the new version.

The tool's stdout and stderr are written to one file per agent, `~/.octoboard/agent-cli-updates/<agent>.log`,
overwritten by each run and kept across restarts, not to a pipe of the daemon's, so an update still running when the
application stops the daemon is not broken by it: the daemon does not stop an update when it exits itself. A graceful
stop the daemon is asked for (`octoboardd stop`, `POST /shutdown`, the `shutdown` request, a planned stop) waits for a
running update to end, up to its own deadline (the ten minutes and the updater's 6 s grace), so the daemon process may
linger until then, and a planned restart is refused while an update runs (`agent_update_running`, see `POST /restart`).
A stop a service manager makes (`systemctl stop` or `restart`, the host shutting down) is cut at the unit's
`TimeoutStopSec` (90 s), after which the update is killed and may be left half installed; outside a unit the update's
tool outlives the daemon, as it always did. An update that ends after the stop began records its outcome and does not take the
environment, judge availability or check again. A daemon started afterwards knows nothing of an update that outlived
the one before it (the status is not stored), so it shows no `running` update and accepts another one; the tool's
outcome is then seen only in the next check. The codes:

| Code | Where | Params | Meaning |
|---|---|---|---|
| `agent_cli_latest_failed` | `latest_error` | — | See above; the text is in `latest_detail` |
| `agent_cli_latest_unreadable` | `latest_error` | — | See above |
| `agent_cli_update_failed` | `update.error` | — | The update command could not be run, ended with a failure or printed an error; the line is in `update.detail` |
| `agent_cli_update_timed_out` | `update.error` | — | The update did not finish in ten minutes and was stopped |

### Daemon updates

A daemon that runs on its own on Linux, the server form (`octoboardd` from the Linux release archive), can update itself.
It is on only where all of these hold: the build has the `self-update` cargo feature, which only the official Linux
release build turns on; the daemon follows no application (no `--parent-pid`); and the host is Linux on x86-64 or ARM64.
Anywhere else `snapshot.daemon_update` is null, `daemon_update_status_updated` is never sent and the three requests are
refused with `daemon_update_unavailable`.

It behaves as the desktop application's update does: **nothing is downloaded and nothing is restarted on the daemon's own.**
The daemon only checks, and each of the other steps is a request of the user's: `update_daemon` replaces the executable,
`restart_daemon` makes it the running build. The status is runtime state, never stored, replayed in the `snapshot` and
announced as `daemon_update_status_updated` with the whole of it.

`DaemonUpdateStatus`:

| Field | Meaning |
|---|---|
| `phase` | `idle`, `checking` (reading the manifest), `downloading` (the archive is downloaded, checked and the executable replaced; `install` and `progress` say how far) or `installed` (the executable has been replaced and the update awaits the restart). A check and a download never run together |
| `available` | The newer release the last check found and none has replaced: `version`, `holder_floor` (or null) and the `channel` it was read from; null when there is none |
| `progress` | `downloaded` bytes and the archive's `total` (or null) while `phase` is `downloading`; null otherwise |
| `installed` | Once `phase` is `installed`: the `version` and `holder_floor` of what replaced the executable, both null when something else replaced it (an install script run meanwhile) and the daemon did not write it |
| `last_check` | The last check that ended: `outcome` (`up_to_date`, `available` or `failed`), `at` (milliseconds since the epoch), `error` (`daemon_update_check_failed` for a failed one) and `detail` (the English text of the failure, cut to 300 characters); null until one has ended |
| `install` | The last download and replacement: `state` (`running`, `succeeded`, `failed`), `started_at`, `finished_at`, `error` and `detail` for a failed one; null until one ran |
| `manual` | Set when an update is available that the daemon cannot install itself: `reason` `not_writable`, the `path` of the executable, and the `command` that installs it by hand, built by the daemon: `curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh \| sh -s -- --bin-dir <the executable's directory, links resolved, POSIX-quoted when needed>`, with ` --beta` on the beta channel. It is run on the daemon's host by whoever may write to that directory; a client shows and copies it as given |
| `updated_from` | The version this daemon replaced when it started, as an update left it (the version recorded in `daemon.version` by the daemon before it was older than this one); null otherwise. It holds until the daemon stops, so a window that opens later is told too; a client shows "Updated to vX" once per version |

**Checking.** The check reads `<repository>/releases/download/updater/<channel>-linux.json`, the release manifest of the
channel the setting `daemon_update_channel` names (`stable`, the default, or `beta`): the `version`, the
`holder_floor` and, under the platform key `linux-x86_64` or `linux-aarch64`, the archive's `url`, its `sha256` and the
`signature` (the content of the `.sig` file `tauri signer sign` writes). A release is offered when its version is
strictly greater than the daemon's, by semantic-version precedence. Only a 404 means there is nothing; any other HTTP
status, a network failure, a manifest that does not read or one without this machine's key is a failed check
(`daemon_update_check_failed`, the cause in `detail`), which leaves what an earlier check found as it was. The manifest is
read through the proxy the login-shell environment names and the system's certificate store, as the registry is for an
agent's CLI. With `daemon_update_check` on (the default) the daemon checks once 30 seconds after it starts, so that the
shell environment is in hand, then every six hours (counted on the wall clock, looked at hourly), and at once when the
setting is turned on or the channel changes; with it off only `check_daemon_update` checks. A check runs on a thread of its own, so one that waits on the network never holds up a stop or a planned restart. No check is made once an update
is installed, until the daemon has restarted (an installed update is forgotten, and checks resume, if the launch path leads to the running build again, as after `octoboardd update --rollback`). A check asked for at once (the channel changed, the check turned on) while one runs is made when that one ends, and a change of channel forgets what the old channel offered (`available`, `manual`) at once, with the automatic check off too. The settings `daemon_update_check` and `daemon_update_channel` are part of
`Settings` and of the agents' settings tools, and are not part of a configuration export.

**Installing.** `update_daemon` is refused before anything is downloaded when the directory of the executable is not
writable by the user the daemon runs as (`daemon_update_not_writable`). The target is the executable at the path the
planned restart starts the successor from, with its links resolved; if that is no longer the running build's file (an
install script replaced it) nothing is downloaded and the update is `installed` with no version. Otherwise the archive
(`octoboardd_<version>_linux_<arch>.tar.gz`, at most 256 MiB) is downloaded to `~/.octoboard/updates/` (a file a stop left there is removed when a daemon starts, unless another process
holds the update lock, and by the next download), and refused as
`daemon_update_unverified` unless its SHA-256 is the manifest's, its minisign signature is made with the release key built
into the daemon (the update key of the desktop application) and the file the signature names is this release's archive
for this architecture (so that an older release, which the key signed too, cannot stand in). Only then is the one file
`octoboardd_<version>_linux_<arch>/octoboardd` unpacked (at most 256 MiB), written beside the old executable with its
permissions, flushed, and run where it lies with `--version` (for at most 15 seconds, its process group killed past
them): unless it answers with exactly the release's version, nothing is replaced or recorded and the installation fails
as `daemon_update_replace_failed`, `detail` "the new build did not start, so it was not installed: …", so a build that
cannot start on the host never reaches the path. Then it is renamed over the executable. The old one is first kept as `octoboardd.previous` (by a link, or a copy
where the file system makes none; for `octoboardd update --rollback`) and only then is the new file renamed over the
path, so that the path is never without a file: a failure of that last rename leaves the executable as it was, with
`octoboardd.previous` holding it too. A running process keeps the file it runs. A failure before the rename touches
nothing; the codes of what failed are `daemon_update_download_failed` (the archive could not be fetched or stored),
`daemon_update_unverified` and `daemon_update_replace_failed`, in `install.error`. A stop that begins meanwhile (an
ordinary or planned stop, a termination signal) ends the download (`daemon_update_download_failed`, `detail` "the daemon
is stopping") and, once the archive is checked, keeps the executable from being replaced
(`daemon_update_replace_failed`), also when it began while the new file was run; the path is looked at once more just before the replacement, and one that is no longer
the running build's file is left alone, the update then being `installed` with no version. A download is also given up,
as `daemon_update_download_failed`, when no byte arrives for 60 seconds (and a connection that is not made in 20
seconds, or an answer that does not start in 60); the read that waits cannot be interrupted, so its thread is left to
end with the request's own deadline, and while two such threads are still waiting no new request is made: it fails at
once with "an earlier download is still being given up" (`daemon_update_download_failed`, or
`daemon_update_check_failed` for a check). Progress is announced every 256 KiB of the archive and at most about four
times a second. The daemon holds `~/.octoboard/update.lock` while it does this, which
`octoboardd update` takes too, so that the two never replace the file together (`daemon_update_running`). After a
replacement the daemon writes `~/.octoboard/update-installed.json` (`version`, `holder_floor`, `from_version`, `from_schema`, the database schema version the replaced build reads, `from_holder_floor`, the holder floor of the replaced build, `path`), by
which a daemon learns, at its next check, `update_daemon` or `POST /restart-check` (which `octoboardd update` asks once it
has replaced the file), of an update `octoboardd update` made under it: it then says `installed`.

**Restarting.** `restart_daemon` asks for the planned restart `POST /restart` and `octoboardd restart` make, so every
session keeps running, with its screen, under the successor. Under a service manager the daemon exits with status 75 and
the manager starts the replaced file (the unit file is never touched); otherwise the daemon starts the successor from its
launch path. If that successor does not start, and the file at the launch path is another build than the running one
while the running build is the one kept as `octoboardd.previous`, the daemon swaps the two back (as `octoboardd update
--rollback` does, forgetting `update-installed.json`) and starts the running build instead, unless the database is at a
schema version above the running build's or the update lock is held; otherwise it exits with the error and the sessions
are kept for the next start. Under a service manager nothing falls back. It is refused with `daemon_update_running` while
this daemon downloads an update, as `POST /restart` is. Before it, a client asks `handover_check` with `installed.holder_floor` and `installed.version` as the
`holder_floor` and `target_version`, to list the sessions and terminals the restart would interrupt, and asks the user.
The window that asked reloads itself once the daemon is back with `hello.daemon_version` equal to the installed version
(any other version than the one it greeted with before, where the installed version is not known), or with a `hello` of
another protocol generation, since the daemon serves its own build's page; while it waits, it keeps reconnecting for up to
60 seconds after sending the restart. Windows whose page is of another version than the daemon's `hello` offer a reload.

`octoboardd update [--check] [--rollback] [--channel stable|beta] [--yes | --no-restart]` does the same from the command
line, in its own process: `update` downloads, checks and replaces now, lets the update lock go, and restarts a running
daemon into the release as `octoboardd restart` does, judged by the release's `version` and `holder_floor` through
`POST /restart-check`: at once where the restart interrupts nothing, after asking where it would or may and standard input
is a terminal, and otherwise (or with `--no-restart`) not at all, exiting 0; `--yes` restarts without asking. A restart
that would or may interrupt work and that the check foresees refused is not requested (exit 1), nor one into the
version the daemon runs already; while a stop or restart is under way (`stop_in_progress`), nothing is requested and the
command follows it, exiting 0 once a daemon runs in its place and 1 when none does. Whatever came of the restart, the command
then asks `POST /restart-check` again, for the daemon to learn of the update. A rollback is followed by the same restart, judged by
the version and `from_holder_floor` the record keeps of the build put back. `--check` only checks (exit 0 up to date, 10 an update is available, 1 failure); `--rollback` swaps `octoboardd.previous`
and the current executable, which keeps the current one as the previous, and names the version it goes back to (from
`update-installed.json`, else by running the previous build with `--version`); it refuses (exit 1, nothing changed) when
the database is at a schema version above the one the previous build reads (`from_schema`), naming the newest copy
`<db>.pre-v<N>` kept before the migration and how to restore it by hand, and goes ahead with a note when that cannot be
told. The channel is read from the daemon's database,
opened read-only and never migrated, and `--channel` overrides it. It refuses while the running daemon follows the desktop
application, and where the directory is not writable it prints the install command for that directory and channel, for
the directory's owner to run. A build that does not update itself prints `curl --proto '=https' --tlsv1.2 -fsSL
https://octoboard.dev/install.sh | sh`.

| Code | Where | Params | Meaning |
|---|---|---|---|
| `daemon_update_check_failed` | `last_check.error` | — | The check could not read the manifest; the text is in `last_check.detail` |
| `daemon_update_download_failed` | `install.error` | — | The archive could not be downloaded or stored; the executable was not touched |
| `daemon_update_unverified` | `install.error` | — | The archive is not what the release published (SHA-256, signature, the file it names, or no daemon in it); the executable was not touched |
| `daemon_update_replace_failed` | `install.error` | — | The new executable could not be put in place, or did not answer `--version` with the release's version; the file at the path is as it was |

`DaemonUpdateStatus`, `snapshot.daemon_update`, `daemon_update_status_updated`, the three requests and the settings were
added within the current protocol generation: a client that does not know them ignores them.

### Remote access

A daemon that follows the desktop application offers two settings of its own, Allow remote access and Allow browser
access: `snapshot.remote_access` is a `RemoteAccess`, and so is the server form's daemon that serves the browser (the
build embeds the UI and it opened its socket), where only browser access is a setting; it is null in every other
daemon. Each is stored by the daemon, off unless the user turned it on (on Windows, a store from before browser access
was a setting began with browser access equal to the remote access it had), applied at the daemon's start and at once
when `set_remote_access` or `set_browser_access` changes it; Settings sends them, and `octoboardd browser on` / `off`
sends `set_browser_access`, the command with the launch key over a control connection. They are independent: either
can be on without the other, and each one's off closes only its own way in and the connections made through it (a
connection's handler is told, as one the owner key opened is at a rotation).

**Allow remote access** (`allowed`, `state`, `failure`) is for another computer reaching this one over SSH. While it is
on, the daemon opens its owner socket (`browser.sock` in the data directory, as the server form's) on macOS and Linux,
and on Windows, whose SSH server cannot forward to a socket, its owner pipe, and serves the UI on the socket: another
computer's application reaches either through `octoboardd proxy`, and a browser on another computer forwards to the
socket. `state` is then `serving`. When the way in could not be opened or the key could not be held, `state` is
`failed` and `failure` says why (`reason`: `no_ui`, `not_private`, `socket_failed`, `pipe_failed` or
`owner_key_failed`; `detail`: the system's words, in English); while it is off, `state` is `off`, and turning it off
closes the socket or pipe and every connection made through it. The server form has no Allow remote access: its
`allowed` is false and its `state` `off`, whatever its socket does, and `set_remote_access` is refused with
`remote_access_unavailable` there.

**Allow browser access** (`browser_allowed`, `browser_state`, `browser_failure`) is the loopback browser port alone, on
Windows and macOS and in the server form, where it is the only setting (the build embeds the UI and the host has a
socket): the daemon serves the UI at `127.0.0.1:<browser_port>` while it is on, so that a browser on this computer opens
the address with no forward run first, and another computer's browser reaches it through an SSH forward to the port.
`browser_port` is that port, set whatever `browser_state` is (null where the daemon offers no browser port: Linux's
desktop daemon): the default browser port, 3369, until `set_remote_access_port` changes it, which takes effect at once
while browser access is on (the old port is let go with every connection made through it, and the new one opened).
`browser_state` is `serving` while the port is open, `failed` when browser access is on and it could not be opened or
the key could not be held (`browser_failure`, `reason`: `no_ui`, `port_in_use` where another program or user holds the
port, `port_is_daemons` for a port equal to the daemon's own TCP port, `port_failed` for any other failure to listen, or
`owner_key_failed`), and `off` otherwise. Turning it off closes the port and every connection made through it, and
nothing else: the socket, the owner pipe and the connections made through them stay, and in the server form the socket,
the owner key and its connections stay as they are. The daemon's own TCP port never takes the owner key.

The daemon holds and accepts the owner key (see "Who may connect") while either way in is open, and refuses it, closing
every connection it opened, once both are off; the server form's holds it from the start. One way in failing to open does
not stop the other from serving, each says its own failure, and turning a setting off and on again, or setting the
port again for browser access (the same port included), tries again.

While anything serves, `address` is the browser's address (`http://127.0.0.1:<port>/?key=<owner key>`) and
`forward_command` the command that reaches the way in from another machine, its remote host left as `<server>`: while the
browser port is open, the address is at that port and the command forwards it on both ends (`ssh -N -o
ExitOnForwardFailure=yes -L 127.0.0.1:<port>:127.0.0.1:<port> <user>@<server>`); otherwise, while remote access serves a
socket (macOS, Linux), they are the socket's, at the default port, which stays the same across launches so the address
can be bookmarked. Where remote access serves on Windows with browser access off, neither is set: the owner pipe is
no browser's way in. Both are null otherwise. `server_addresses` is what another computer can reach this one by, to put in
`<server>`: this computer's name (on macOS the Bonjour name, `<LocalHostName>.local`; on Linux the host name and on
Windows the computer name, each as the system reports it, since `.local` is an mDNS name those systems may not answer
to), then the IPv4 and then the IPv6 addresses of its active network interfaces, with loopback, unspecified, multicast
and link-local ones (`169.254.0.0/16`, `fe80::/10`) and `localhost` names left out, as are deprecated, tentative and
failed addresses where the system says so (Linux, Windows) and temporary IPv6 addresses on Linux (kept on macOS and
Windows); each is text that `ssh` takes after `user@` as it is, an IPv6 address too. The list is read whenever the state
is built, and is empty while neither state is `serving` or where the computer reports none; a client that finds the
field missing, from a daemon that predates it, offers none.

The owner record names whether the daemon takes the owner key at its owner endpoint, the socket or on Windows the owner
pipe (`owner-key`: while remote access serves, and always in the server form), and the browser port while it is open
(`browser-port=<port>`), so `octoboardd address` prints the browser port's address and forward while it is open, else the
socket's while remote access serves, and says that neither is on otherwise, and `octoboardd proxy` finds the endpoint
only while remote access serves. On Windows the owner pipe is `\\.\pipe\octoboard-owner-<hash of the data directory>`: the
daemon creates it refusing remote clients, owned by and open only to the daemon's user (where the name is taken, it joins
only a pipe of its own user), and `octoboardd proxy` and `address --json` refuse a pipe of that name owned by anyone else. A
pipe that could not be opened (its name held by another program or user) is `failure.reason` `pipe_failed`. The TCP port
of a daemon that follows the application serves no UI, on any system.

While `state` is `serving`, `connection` holds the connection details another device's application sets itself up from
(`text`, as `octoboardd connection` prints them, with the name this computer announces as the host (the same name
`server_addresses` starts with, on macOS `<LocalHostName>.local`), the default SSH port, the SSH server's host key
fingerprint where it can be read and the path of the daemon's own executable; `qr`, the QR code of `text` as rows of `1`
(dark) and `0` (light) modules, without a quiet zone); it is null otherwise, browser access alone included. The desktop
application's daemon runs only while the application does, so another device reaches it only then.

### Configuration export

`export_configuration` produces the document a user carries to another machine. The reply, `configuration_exported`,
holds it under `document`; a client saves it as a file and does not build or alter it. The document is JSON and is the
input of the import as much as a file the user keeps, so its shape is part of this contract.

```
Document { format: "octoboard-configuration", version: 4,
           exported_by,              // the Octoboard version that exported it, or null; informational
           settings?: DocumentSettings,                      // present exactly when at least one settings section was
                                                             // exported, whichever consoles
           accounts?: DocumentAccounts,                      // present exactly when the accounts were exported
           consoles: DocumentConsole[] }                     // empty when no console was exported
DocumentSettings { // every key is optional (absent or null: not carried); a section is carried when any of its keys is
                   // general
                   interface_language?,                 // the interface language tag the daemon held
                   resume_sessions_on_start?,           // absent in a document of a build without the setting
                   run_in_background?,                  // bool, added by a client that has the setting
                   show_menu_bar_icon?,                 // bool, added by a client that has the icon
                   session_composer?,                   // bool, added by a client that has the session composer
                   composer_send_key?,                  // "enter" | "primary_enter", added by a client that has the session composer
                   keep_awake?,                         // bool, Prevent sleep, built by the daemon when the General section is exported
                   keep_awake_when?,                    // "always" | "working", built with `keep_awake`
                   auto_close_idle_shell_terminals?,
                   session_order?: { sessions?, active_projects?, inactive_projects? },
                                                        // the sort orders ("status"|"started", "status"|"name"|"used",
                                                        // "name"|"used"), added by the client
                   // appearance
                   appearance?,                         // "light" | "dark" | "system", added by the client
                   markdown_style?,                     // the style's id, added by the client
                   terminal_font_size?,                 // whole pixels, added by the client
                   terminal_scroll_speed?,              // the multiplier of the terminals' wheel scroll speed, added
                                                        // by the client
                   // git
                   default_clone_dir?,                  // `~/<relative path>` under the exporting machine's home
                                                        // directory, otherwise the absolute path; whatever
                                                        // `include_paths` says
                   auto_pull_repositories?,
                   git_workflow?: GitWorkflowSettings,  // when present, all five items are
                   // agent_behavior
                   auto_approve_session_requests?,
                   auto_approve_resume_requests?,
                   auto_approve_branch_claims?,
                   auto_approve_extension_changes?,
                   auto_approve_account_switches?,
                   auto_approve_handoffs?,
                   auto_approve_scheduled_task_changes?,
                   ask_questions_as_choices?,
                   keep_sessions_in_own_project?,
                   // keyboard_shortcuts
                   keyboard_shortcuts?,                 // the exporting client's changed shortcuts by command id
                                                        // (`{}`: all at their defaults), added by the client, never
                                                        // the daemon (see below)
                   // cleanup
                   auto_delete_unresumable_archives? }
DocumentConsole { name, icon?, default_agent,
                  project_session_agent?,                           // absent or null: follows default_agent
                  accounts: { <provider id>: … },                   // each an AccountName or null
                  launch: { <provider id>: … },                     // each { model, effort, compatibility }; model and effort
                                                                    // are null when unset, compatibility holds only
                                                                    // the switches a document carries and may be left
                                                                    // out; an agent's entry may be left out
                  project_session_launch: { <provider id>: … },     // the same shape
                  console_session_prompt?,                          // absent or null: none
                  memories?: DocumentMemoryEntry[],                 // newest first, without local entries;
                                                                    // absent: none
                  projects: DocumentProject[] }
DocumentMemoryEntry { summary, content }                            // a console memory entry without its id,
                                                                    // writer, times or version
DocumentProject { name, path,                                       // absolute; only the last segment without paths
                  source: "local"|"parent"|"git", remote_url?, default_agent?, pinned, tags: string[],
                  description?,                                     // absent or null: none
                  accounts: { <provider id>: … },                   // each a ProjectAccountRef; an agent left out
                                                                    // inherits
                  launch: { <provider id>: … },                     // each { model, effort, compatibility }; model and effort
                                                                    // are null when unset, compatibility holds only
                                                                    // the switches a document carries and may be left
                                                                    // out; an agent's entry may be left out
                  git_workflow: GitWorkflowOverride }                // both export scopes; an item that is null follows
                                                                    // the application-wide value
AccountName       { name }
ProjectAccountRef { kind: "inherit" } | { kind: "default" } | { kind: "account", name }
DocumentAccounts  { added_agents?: Agent[],                 // the added agents in their order; absent when the exporting
                                                            // machine had not decided the list yet (an import adds none)
                    agents: DocumentAgentAccounts[],        // an entry for each agent with an account, a named default
                                                            // account or a turned-off one, in the order `providers`
                                                            // lists them
                    agent_settings?: DocumentAgentSettings }   // null only in a document upgraded from version 1 that
                                                            // had no settings: none applied
DocumentAgentSettings { auto_select_account, auto_switch_on_usage_limit, auto_start_quota_windows,
                        provider_settings: { "<agent>": { "<setting>": boolean|string } },
                                                             // the user's explicit choices of the settings that are
                                                             // `exported`; one never chosen for is left out
                        agent_tags: { "<agent>": string[] } }  // an agent without tags is left out
DocumentAgentAccounts { agent,                               // a provider id
                        default_account: { name, position, disabled? },    // name: what the user called it (null when
                                                            // unnamed); position: how many accounts come before it in
                                                            // the display order; disabled: whether the user turned it
                                                            // off (null in an upgraded version 1: an import leaves
                                                            // this machine's flag)
                        accounts: DocumentAccount[] }        // the accounts the user owns, in the display order
DocumentAccount   { name, directory, disabled: bool }
```

- **Scope.** The regions are chosen one by one (see the `export_configuration` request): the consoles and projects
  (`consoles`: one, all or none; `consoles` is empty for none), the application settings by section of Settings
  (`settings`) and the accounts (`accounts`). `settings` is present exactly when at least one section was exported and
  `accounts` exactly when the accounts were: nothing may be inferred from the presence of one about the others. A
  section is carried by a document when any of its keys is present. The sections and their keys: General
  (`interface_language`, `resume_sessions_on_start`, `run_in_background`, `show_menu_bar_icon`, `session_composer`,
  `composer_send_key`, `keep_awake`, `keep_awake_when`, `auto_close_idle_shell_terminals`, `session_order`), Appearance (`appearance`, `markdown_style`,
  `terminal_font_size`, `terminal_scroll_speed`), Git (`default_clone_dir`, `auto_pull_repositories`, `git_workflow`), Agent behavior
  (`auto_approve_session_requests`, `auto_approve_resume_requests`, `auto_approve_branch_claims`,
  `auto_approve_extension_changes`, `auto_approve_account_switches`, `auto_approve_handoffs`, `auto_approve_scheduled_task_changes`, `ask_questions_as_choices`,
  `keep_sessions_in_own_project`), Keyboard shortcuts
  (`keyboard_shortcuts`) and Cleanup (`auto_delete_unresumable_archives`); the Agent accounts section is the accounts
  region. A document names no section, only keys, so a document written by a release that grouped the keys differently
  (App behavior apart from General, the appearance and Markdown style under General) is read as it is: each of its keys
  counts toward the section it belongs to now. A key the document does not carry (absent or `null`) is left as this
  machine has it; `resume_sessions_on_start` is also absent in a document of a build without the setting. The client's
  own keys are `appearance`, `markdown_style`, `terminal_font_size`, `terminal_scroll_speed` (the multiplier of the
  terminals' wheel scroll speed), `session_order`, `run_in_background`,
  `show_menu_bar_icon`, `session_composer` (whether the session composer is on), `composer_send_key` (the key that sends from it) and `keyboard_shortcuts`, which the daemon never builds, stores or reads: the client adds them to
  the document it saves, for the sections chosen only, applies them itself on import, and the daemon passes them through
  (`settings_applied` carries them back as they came), except `terminal_font_size`, which it normalises: a number that
  is not negative rounds to the nearest whole pixel, and anything else (a negative number, text) reads as absent, so
  `settings_applied` carries the rounded size or none, and `terminal_scroll_speed`, which it reads leniently: a finite
  non-negative number is kept as it is, and anything else reads as absent. `session_order` is
  `{ sessions, active_projects, inactive_projects }`, each part optional and passed through unchecked; the client writes
  all three, and on import applies each part whose value it knows. The settings of the Agent accounts section travel
  with the accounts, in `accounts.agent_settings`. Consoles are ordered by creation time and a console's `projects` by
  name, with the stored id breaking a tie, so the order is the same on every export; the id itself is not in the
  document. `projects` is all of a console's projects, whether or not a project is a git repository.
- **Nothing is an id.** No console, project or account carries an `id`. A console's `workdir` is not in the document
  either: the daemon derives it from the console's id when it creates the console, so it would carry that id and the
  daemon's own layout, and an import creates its console, and so its directory, itself. A console's `accounts.<agent>`
  is an `AccountName`, or `null` for the agent's default account; an export without the accounts region names no
  account at all, so every console's is `null` and no project's is `account` (one that named an account is written
  `inherit`). A project's is a `ProjectAccountRef`, which keeps the three states of `Project.accounts.<agent>`:
  `inherit` the console's reference, `default` to pin the agent's default account even where the console names
  another, or the named account. A reference holds the account's name alone: its agent is the one whose entry it sits
  in (`accounts.claude` is a Claude Code account), so the document has no second statement of it to contradict. An
  import matches the name without regard to case, since account names are unique within an agent only compared that
  way (`Work` and `work` are one name); matching exactly would send a reference to the default account for no better
  reason than how the name was typed.
- **The accounts region.** `accounts` is the account structure of this machine and never a credential. It holds the
  added agents (`added_agents`, in their order; a list not yet decided counts every agent as added) and, for each added
  agent and each other agent that has an account of its own or a named or turned-off default account, `default_account`
  (the name the user gave it, if any, and its `position` in the agent's display order, which is the number of accounts
  listed before it) and the `accounts` the user owns, in the display order (the saved order, then the accounts added
  since, as a client shows it). An account is its `name`, its `directory` and whether the user turned it off for new
  work (`disabled`); the default account has its `disabled` flag too. The region also holds `agent_settings`. It is all
  of the accounts whatever consoles are exported. It carries no account id, no credential or login state, no quota
  reading, no account's `share_default_config` or `share_default_config_incomplete` (turning sharing on moves files
  outside Octoboard's own directory, so it is turned on by hand) and not the default account's directory (the agent
  resolves it on the importing machine). A `directory` is written `~/<relative path>` when it lies under the exporting
  machine's home directory (`~` for the home directory itself), so no user name leaks. The relative part is always
  written with `/`, whatever the exporting host's separator, since a document moves between machines; an import
  translates it to its own separator, and also accepts `~\` where the importing host writes paths with a backslash.
  Elsewhere it is the absolute path, in the exporting host's native spelling. `include_paths` does not touch it: an
  account cannot exist without its directory, so the directories are always written.
- **Not exported.** An account's `config_dir` in a console's or project's reference: those are an `AccountName`, and the
  importing machine's accounts (those of the `accounts` region, once imported) are what a reference is rebound to. A
  reference whose account no longer exists, or belongs to another agent than its field, is dropped as deleting the
  account would have left it: `null` on a console, `inherit` on a project. Sessions, pages, transcripts, trust state (a
  project's `trust_consent`, the trusted directories) are not configuration and are not in the document. Neither is a
  setting whose enabling itself modifies files outside Octoboard's own directory (an account's sharing of the default
  configuration), nor a provider setting that is not `exported` (`ProviderInfo.settings`); the user turns those on by
  hand on the importing machine.
- **Machine-local paths.** `Project.path` is an absolute path of the exporting machine, as stored, and is only a
  starting point for an import to resolve against its own filesystem; an account `directory` outside the home
  directory is the other (see the accounts region). With `include_paths` false the export writes only the path's last
  segment instead (`""` for a path with none, such as `/`), so the document names no directory of the exporting
  machine; the format `version` is unchanged, and an import reads such a name as a directory name, not a path (see
  "Configuration import").
- **`remote_url`** is what is recorded for the project (see "Records"); the export reads it from the stored record
  and runs no `git`. It is absent for a directory that is not a repository and for one with no remote. A credential
  in it (`https://user:token@host/...`) is removed in either mode, so the document never carries one. With
  `include_paths` false it is kept only when it may be cloned from
  (`project_git::remote_url::is_clonable_url`); a local path or a `file:` URL is dropped, as it would point into the
  exporting machine.
- **Memory.** A console carries its memory entries in `memories`, the most recently updated first, with their
  `summary` and `content` alone; an entry's id, who wrote it, when, its version and `local` stay behind. Local entries
  are left out, since they hold only on the exporting machine. A project's place's memory never travels.
- **Models and efforts** are exported as stored. They are free text read only when a session is launched, so a value
  the importing machine's agent does not offer is not an error here.
- **Version.** `format` tells a configuration document from any other JSON; `version` is an integer, 4 today. It is
  raised when a change would make a reader written for a released version misread a document: a field removed, or given
  another meaning. A field added is not such a change, and a reader ignores one it does not know. An import reads the
  current `version` and upgrades every older one from 1 (what the beta releases wrote) on the raw document before
  anything else reads it, so an inspection and an import see the same upgraded document; it refuses a `format` it does
  not know, or a `version` that is not between 1 and the current one, before creating anything. Version changes and
  upgrade steps are written only between released versions: a change no release has carried is made in place, at the
  current `version`, and raising `version` past a released one adds the step that upgrades a document of that version.
  Three steps exist. 1 to 2: the five settings of the Agent accounts section (the three switches, `agent_tags` and
  `provider_settings`) move from `settings` into `accounts.agent_settings` (a document that has them but no accounts
  region gets one with no agents, so they are kept, and an import applies them with the accounts), an account's
  `share_default_config` is dropped, and what version 1 never carried (`settings.default_clone_dir`, a default account's
  `disabled`, and `accounts.agent_settings` of a document with no `settings`) is written `null`, which leaves this
  machine's value as it is. 2 to 3: `settings.sidebar_order_by_status` is dropped, as a client keeps the sidebar's sort
  itself. 3 to 4: `settings.interface_language` tags the two Chinese languages by region, `zh-Hans` becoming
  `zh-CN` and `zh-Hant` becoming `zh-TW`.
  `exported_by` records the Octoboard version that produced the document, for diagnosing one that misbehaves; an import
  never reads it and it takes no part in `version`. Each agent's settings are nested: a console's `accounts`, `launch`
  and `project_session_launch` and a project's `accounts` and `launch` are objects keyed by agent, and an agent's entry
  that is left out is unset.

### Configuration import

An import is two requests. `inspect_configuration` reads a document and answers what an import of it would meet on this
machine, changing nothing; `import_configuration` takes the document again, together with the choice made for each
project, and creates. A client sends the same `document` to both and does not alter it between them. The document is
untrusted input: its paths and URLs are data this machine checks, and nothing in it is acted on as it stands.

```
configuration_inspected { settings_sections: SettingsSection[],   // the sections the document carries, in Settings order
                          settings?: { auto_pull_repositories, current_auto_pull_repositories,
                                      auto_close_idle_shell_terminals,
                                      current_auto_close_idle_shell_terminals,
                                      auto_delete_unresumable_archives,
                                      current_auto_delete_unresumable_archives,
                                      resume_sessions_on_start,   // the document's, or this machine's when it has none
                                      current_resume_sessions_on_start,
                                      keep_awake,                 // the document's, or this machine's when it has none
                                      current_keep_awake,
                                      keep_awake_when,            // "always"|"working"; the document's, or this machine's when it has none or names one this build does not know
                                      current_keep_awake_when,
                                      auto_approve_session_requests,
                                      current_auto_approve_session_requests,
                                      auto_approve_resume_requests,
                                      current_auto_approve_resume_requests,
                                      auto_approve_branch_claims,
                                      current_auto_approve_branch_claims,
                                      auto_approve_extension_changes,
                                      current_auto_approve_extension_changes,
                                      auto_approve_account_switches,
                                      current_auto_approve_account_switches,
                                      auto_approve_handoffs,
                                      current_auto_approve_handoffs,
                                      auto_approve_scheduled_task_changes,
                                      current_auto_approve_scheduled_task_changes,
                                      ask_questions_as_choices,
                                      current_ask_questions_as_choices,
                                      keep_sessions_in_own_project,
                                      current_keep_sessions_in_own_project,
                                      // a value the document does not carry is this machine's own
                                      git_workflow: GitWorkflowSettings,
                                      current_git_workflow: GitWorkflowSettings,
                                      default_clone_dir?,        // the document's, as it resolves here (`~/` expanded);
                                                                 // absent when it carries none or it is not usable
                                      foreign_default_clone_dir: bool,   // it is absolute in the other operating system's style
                                      current_default_clone_dir },
                          accounts?: InspectedAccounts,       // present when the document carries accounts
                          consoles: InspectedConsole[],
                          settings_versions: { [path]: number } }   // see "Checked writes"
InspectedAccounts { agents_to_add: Agent[],                  // document agents not yet added here, in the document's order
                    agents: InspectedAgentAccounts[],        // in the document's order, one entry for each agent
                    agent_settings?: InspectedAgentSettings }   // present when the document carries them
InspectedAgentSettings { auto_select_account, current_auto_select_account,
                         auto_switch_on_usage_limit, current_auto_switch_on_usage_limit,
                         auto_start_quota_windows, current_auto_start_quota_windows,
                         provider_settings: { "<agent>": { "<setting>": boolean|string } },
                         current_provider_settings: { "<agent>": { "<setting>": boolean|string|null } },
                         agent_tags: { "<agent>": string[] },
                         current_agent_tags: { "<agent>": string[] } }
InspectedAgentAccounts { agent,
                         accounts: InspectedAccount[],        // in the document's order
                         default_name?,                       // the name the document gives the default account
                         default_name_applies: bool,          // whether an import would apply it
                         default_disabled?: bool,             // whether the document says it is turned off
                         default_disabled_applies: bool }     // whether that differs from this machine's flag
InspectedAccount  { name, directory,                         // as the document records them
                    foreign_directory: bool,                  // `directory` is absolute in the other operating system's style
                    proposed_directory?,                      // as it resolves here (`~/` expanded); absent when it
                                                              // cannot be resolved
                    status: "new" | "existing" | "directory_in_use" | "invalid",
                    in_use_by?,                               // for "directory_in_use": the name of the account that uses it
                    error?: Failure,                          // for "invalid": why
                    disabled }
InspectedConsole  { name, account_fallbacks: AccountFallback[], projects: InspectedProject[] }
InspectedProject  { name, path, remote_url?,            // as the document records them
                    foreign_path: bool,                  // `path` is absolute in the other operating system's style
                    offers: { exported_path?, default_clone_dir?, clone? },   // each the directory it would use
                    default?: "exported_path" | "default_clone_dir" | "clone",
                    in_document_clone_dir?: OffersUnderCloneDir,   // present when the document carries a usable default
                                                                    // clone directory other than this machine's
                    account_fallbacks: AccountFallback[] }
OffersUnderCloneDir { offers: { exported_path?, default_clone_dir?, clone? },   // as `offers`, the clone-dependent
                                                                                // two worked out under the document's
                                                                                // own clone directory
                      default?: "exported_path" | "default_clone_dir" | "clone" }   // the choice preselected there
AccountFallback   { agent, name }                          // a reference that matches no account on this machine

import_configuration { document, resolutions?: ProjectResolution[], apply_settings?: SettingsSection[],
                       apply_accounts?: bool, apply_agents?: Agent[],      // apply_agents: absent is every agent the document carries
                       account_resolutions?: AccountResolution[],
                       apply_consoles?: bool,                // absent is true; false creates no console or project
                       apply_clone_dir?: bool,               // absent is true; false keeps this machine's default clone
                                                             // directory when `git` is among `apply_settings`
                       import_id?: string,                   // names the import in `configuration_import_progress`; absent sends none
                       settings_versions?: { [path]: number } }   // the inspection's; checks the settings writes (see "Checked writes")
AccountResolution { agent, account,                     // `account`: the index among the document's accounts of `agent`
                    directory?,                         // another directory, absolute or starting with `~/`; or
                    leave_out?: bool }                  // true, to leave the account out; exactly one of the two
ProjectResolution { console, project,                   // indexes into the document
                    choice: { kind: "exported_path" } | { kind: "default_clone_dir" } | { kind: "clone" }
                          | { kind: "directory", path } }

configuration_import_progress { import_id, item: ImportItem, state: "waiting" | "creating" | "cloning" | "done" | "failed" | "not_attempted",
                                error?: Failure }            // `error` with `failed` only
ImportItem        { kind: "console", console } | { kind: "project", console, project }
                  | { kind: "account", agent, account }
                  | { kind: "clone_dir" }       // the default clone directory, written before anything is created
                  | { kind: "agent_settings" }  // the Agent accounts settings, applied after the accounts
                  | { kind: "settings" }        // the application settings of the listed sections, without those two

configuration_imported { settings_applied?: { auto_close_idle_shell_terminals?, auto_pull_repositories?, auto_delete_unresumable_archives?,
                                           resume_sessions_on_start?, auto_approve_session_requests?,
                                           auto_approve_resume_requests?, auto_approve_branch_claims?,
                                           auto_approve_extension_changes?,
                                           auto_approve_account_switches?, auto_approve_handoffs?, auto_approve_scheduled_task_changes?,
                                           ask_questions_as_choices?, keep_sessions_in_own_project?, git_workflow?,
                                           default_clone_dir?,          // only when it was applied
                                           interface_language?,         // only when this build offers it
                                           appearance?, markdown_style?, terminal_font_size?, terminal_scroll_speed?,
                                           session_order?,
                                           run_in_background?, show_menu_bar_icon?, session_composer?, composer_send_key?,
                                           keyboard_shortcuts?,
                                           keep_awake?, keep_awake_when? /* only a name this build knows */ },
                                                                    // only keys of the sections listed in `apply_settings`;
                                                                    // the client-held ones are the document's, as they came
                                                                    // (`terminal_font_size` rounded to a whole pixel,
                                                                    // `terminal_scroll_speed` dropped when it is no finite
                                                                    // non-negative number)
                         settings_error?: Failure,   // the settings asked for could not be applied
                         clone_dir_applied?,         // the default clone directory written, which stays written when
                                                     // `settings_error` is set
                         accounts?: ImportedAccounts,        // present only when `apply_accounts` was sent
                         consoles: ImportedConsole[] }
ImportedAccounts  { agents_added: Agent[],                 // appended to the added agents, in the order they were
                    agents: ImportedAgentAccounts[],       // in the document's order, one entry for each agent
                    agent_settings_applied?: DocumentAgentSettings,   // what was applied; absent when none or it failed
                    agent_settings_error?: Failure }       // the Agent accounts settings could not be applied
ImportedAgentAccounts { agent,
                        accounts: ImportedAccount[],        // in the document's order
                        default_name_applied: bool,
                        default_disabled_applied?: bool }   // the flag the default account was changed to (true disabled, false enabled); absent when it was not changed
ImportedAccount   { name, status: "created" | "existing" | "left_out" | "failed",
                    account?,                           // the id of the account created, or of the one that existed
                    error?: Failure }                   // of a failed one
ImportedConsole   { name, status: "created" | "failed",
                    console?,                           // the id of a created console
                    error?: Failure,                    // of a failed one
                    account_fallbacks: AccountFallback[],    // empty unless the console was created
                    projects: ImportedProject[] }       // all "not_attempted" for a failed console
ImportedProject   { name, status: "created" | "left_out" | "failed" | "not_attempted",
                    via?,                               // the choice that placed a created project
                    project?,                           // the id of a created project
                    error?: Failure,                    // of a failed one
                    account_fallbacks: AccountFallback[] }   // empty unless the project was created
Failure           { code, params, message }             // as an `error` reply carries them
```

- **Refused before anything is created.** The document is refused when it is not a configuration document
  (`configuration_not_recognised`), when its `version` is not one this daemon reads
  (`configuration_version_unsupported`; checked before the rest of the body is read, since another version may be shaped
  in ways this one cannot read), or when it cannot be read (`configuration_unreadable`). Applying also refuses an
  impossible resolution, of a project or of an account (`import_resolution_invalid`), a request for settings sections,
  accounts or an agent's part of them the document does not carry (`import_settings_missing`, `import_accounts_missing`,
  `import_agent_missing`), and whatever `create_console` would refuse of any console of the document
  (`icon_not_an_image`, `icon_too_large`, with the console's name in `console_name`). Past that point nothing is refused
  and nothing is undone: what goes wrong is reported in the result (below), because by then earlier consoles and
  projects exist and have been broadcast, and a rollback would contradict that an import always creates and goes through
  the ordinary association.
- **Agents this build does not support.** An entry of `accounts`, `launch` or `project_session_launch` keyed by an
  agent that is not a registered provider is ignored, and so are such an agent's `provider_settings` and `agent_tags`
  entries; the rest of the document is read as it stands. A document that names such an agent anywhere else (in
  `added_agents`, as the `agent` of a `DocumentAgentAccounts`, or as a console's or project's `default_agent` or a
  console's `project_session_agent`) cannot be read, and is refused as `configuration_unreadable`.
- **Memory.** Each console created receives the entries of its `memories` as the console memory tools would create
  them (the summary trimmed), each with a new id, not local, written by the user (`updated_by` `{ kind: "user" }`) at the time
  of the import, at version 1, its index in the document's order; a console without `memories` gets none. Memory is
  imported only into the consoles an import creates, so nothing is merged with entries already on the machine. An
  entry the memory tools would refuse (a summary or content past the entry's rules), or more entries than a console
  holds make the document unreadable (`configuration_unreadable`, `detail` naming the console by index and the entry
  by its index in `memories` and its summary), so the inspection refuses it too.
- **Four directories.** A project is placed in one of: the path the document records (`exported_path`); the last
  segment of that path under this machine's default clone directory (`default_clone_dir`; Settings, `~/Projects`
  unless set), the usual case of the same layout under another root; a fresh clone of the recorded `remote_url` into
  the default clone directory (`clone`); or a directory the caller names (`directory`, never offered). Inspecting
  offers only the choices the project's state allows, and each offer is the directory it would use. The recorded path
  is offered when it is absolute and is an existing directory; the derived path when it is an existing directory; the
  clone when the URL may be cloned from (below) and the directory the clone would create does not exist yet. The
  `default` is the first offered of the recorded path, the derived path and the clone, and absent when nothing is
  offered. A project with no offer is left out unless the caller points at a directory.
- **A path written on another operating system.** The document records each project's path as the exporting machine
  wrote it. A path that is absolute in the other style (a Windows path such as `C:\work\app`, `C:/work/app`,
  `\\server\share` or `\\?\C:\app` read on macOS or Linux; a path starting with `/` read on Windows) names nothing on
  this machine, so it derives nothing: neither `exported_path` nor `default_clone_dir` is offered for the project, under
  this machine's clone directory or the document's, and choosing either is refused as `import_choice_unavailable`. The
  inspection sets `foreign_path` on it so a client can say why; `clone` is unaffected. A name alone (a document exported
  without paths) and a path of this machine's own style are read as before.
- **What may be cloned from.** `remote_url` is checked as data: an `http`, `https`, `ssh`, `git+ssh`, `ssh+git` or
  `git` URL, or the `host:path` form, with no whitespace or control character in it and a host that does not begin
  with `-`, nor does the part before it. A local path, a `file:` URL, `ftp` and the helper transports (`ext::`,
  `fd::`) are not offered and are refused when chosen (`import_choice_unavailable`), so a document cannot make the
  daemon run a command or read a path of this machine. A URL with a credential in it is refused the same way (as
  `add_project` refuses it), so a hand-edited document cannot plant one, and the inspection shows the URL without it.
  This is stricter than `add_project`, which leaves the choice to git: a few transports git supports are not accepted
  here. The recorded path is likewise taken only if it is absolute (not relative, not starting with `~`), and the
  derived path is built from the last segment of the path after its `.` and `..` are resolved. A bare name, a `path`
  of one plain segment (what an export without paths records), is never a recorded path and so never offers
  `exported_path`; it is taken only as the directory name of the derived choice. `""`, `.`, `..` and a relative path
  of several segments yield no derived path either.
- **Account references.** A reference is rebound to the account of the agent whose field holds it with the same name,
  compared without regard to case. One that matches no account is bound to that agent's default account (`null` on a
  console, `default` on a project, pinned rather than inheriting) and is listed in `account_fallbacks`: on the console
  for its own references, on the project for the project's. A reference that matches an account of this machine is not
  listed. Inspecting lists what would fall back, which includes a name the document's accounts would create (an account
  with status `new`), since it matches no account on this machine yet: the client compares the list with the document's
  accounts and the user's choices to tell a reference that will resolve from one that will not. The result lists what
  did fall back, and a project's list is empty unless the project was created. The accounts are created before the
  consoles, so with `apply_accounts` a reference binds to an account the import created, and falls back only when that
  account was left out or failed.
- **Importing accounts.** Inspecting, for each account of the document, of each agent in the document's order, gives a
  `status`. `existing`: an account of the same agent has the name (trimmed, compared without regard to case); an import
  uses it as it is and never modifies it. Otherwise the account is judged as the Add account form would: `invalid` when
  the name is blank or is one the form refuses (the word `Default`, a name the default account has been given, or one an
  earlier account of the document takes: `error` is the form's refusal, such as `account_name_taken`) or the directory
  is not absolute once resolved (`config_dir_not_absolute`, `field_required`); `directory_in_use` when the proposed
  directory is already another account's of that agent, the default account included, or an earlier new account's of the
  document, by the form's own comparison (`in_use_by` names it); otherwise `new`. The `proposed_directory` is the
  document's directory as it resolves here: `~` and `~/...` expanded against the home directory, an absolute path as it
  is (a bare name is no directory: `config_dir_not_absolute`); a directory that does not exist is fine. A directory that
  is absolute in the other operating system's style (see "A path written on another operating system" above) proposes
  nothing and is `invalid` with `config_dir_not_absolute` all the same, and the inspection sets `foreign_directory` on
  the account so a client can say why, in place of that reason. `agents_to_add`
  lists the document's added agents missing from this machine's list (none while this machine's list is undecided).
  `default_name` is the name the document gives the agent's default account, and `default_name_applies` is true only
  when this machine's default account of that agent has no name of its own and the name is neither blank nor `Default`
  and collides with no account of the agent, the ones the import would create included. Applying, with `apply_accounts`,
  does this before any console is created, and nothing in it is undone: (1) every agent of `added_agents` not on this
  machine's list is appended, in the document's order (a list not yet decided is filled first, as `add_agent` does, and
  where it stays undecided nothing is appended, `agents_added` empty); (2) each account in the document's order:
  `existing` (judged before this step, so the document's own duplicates are not) is used and untouched (`existing`, with
  the id), one with an `account_resolutions` entry `leave_out` is skipped (`left_out`), and any other is created through
  the Add account form's validation, with the entry's `directory` in place of the document's when it has one
  (`created`); a failure (a directory now in use, a refused name or directory) is that account's `failed` with its
  `error`, and the import goes on; (3) the new accounts come after the agent's other accounts in its display order, in
  the document's order (the order is saved, so it does not depend on creation times); (4) a created account takes the
  document's `disabled` flag and never shares the default configuration (turning sharing on moves files outside
  Octoboard's own directory); (5) the default account's name is applied under the rule above (`default_name_applied`),
  and its disabled flag as the document has it, when it says (`default_disabled`, applying when it differs from this
  machine's: `default_disabled_applies`; `default_disabled_applied`, the flag it was changed to); (6) the Agent accounts
  settings (below). Every change is broadcast as the same change made by hand is (`settings_updated`). Nothing is logged
  in: the accounts are created without credentials, and the user logs each one in afterwards.
- **Choosing agents.** With `apply_agents` the steps above run for the listed agents only: the document's accounts are
  reduced to those agents' entries, their places in `added_agents` and their `provider_settings` and `agent_tags`, with
  the three switches kept whole, before anything is checked or announced, so progress items, results and the references
  of consoles and projects see only what is applied. `account_resolutions` are indexed against the whole document, so
  one naming an account of an agent left out is no refusal.
- **Applying.** The order is the default clone directory (with `git` in `apply_settings`, unless `apply_clone_dir` is
  false), then the accounts (with `apply_accounts`) and the Agent accounts settings after them, then the consoles and
  projects (unless `apply_consoles` is false, which creates none and reads no `resolutions`), then the rest of the
  application settings (with `apply_settings`, those of the sections listed). Every console of the document is created
  new, with its own working directory, whether or not one of its name exists: console names are not unique. The projects
  of a console go through the ordinary association (`add_project`), so each is checked and broadcast exactly as one
  added by hand: the directory must exist, the tags and launch settings are normalised, and a directory already
  associated with that console is refused (`all_projects_already_added`, reported on the project). A project's pin,
  tags, description, default agent (none stays none and is not detected from the directory), account references, models,
  efforts and worktree override come from the document; its `source` is `git` for a clone and `local` otherwise, and its
  `remote_url` is the one it was cloned from or the one read from its directory. Folder trust is not in the document: an
  imported project is untrusted like any other and goes through the trust flow when its first session opens.
- **Application settings.** A document carries `settings` when they were exported; `settings` of the inspection is
  present when the document has them, with the document's value and the value this machine has now, so a client can show
  what applying would change. Only the sections `import_configuration` lists in `apply_settings` are applied, and only
  their keys (the keys of the others are neither applied nor echoed), because `auto_pull_repositories` makes the daemon
  fast-forward the user's repositories on its own and `auto_delete_unresumable_archives` makes it delete archived
  sessions on its own, which changes how this machine behaves. `auto_approve_session_requests`,
  `auto_approve_resume_requests`, `auto_approve_branch_claims`, `auto_approve_extension_changes`, `auto_approve_account_switches`, `auto_approve_handoffs`,
  `auto_approve_scheduled_task_changes` and `ask_questions_as_choices` and `keep_sessions_in_own_project` are carried and applied the same way; the seven approvals
  make the daemon approve agents' session, resume and branch claim requests, extension library changes, account switches, handoffs and scheduled task changes without asking the user,
  which is why the review states it when the document turns one on. `ask_questions_as_choices` is on by default, so a
  document usually turns it off; the review shows either change as it does for the other switches.
  `keep_sessions_in_own_project` is off by default, so a document usually turns it on, which makes the daemon refuse the
  git updates and file edits of project sessions in other projects (the edit guard only for sessions launched
  afterwards), which is why the review states it. `git_workflow` is carried and applied the same way, item by item. A
  project's own `git_workflow` override is not a setting of this kind: it travels with the project in both
  export scopes and a created project takes it, an item that is `null` following the application-wide value. They are
  applied last, through the same path as `update_settings` (so they are normalised and `settings_updated` is broadcast
  when the value changes), and `settings_applied` in the result reports what was applied. Listing a section the document
  does not carry is refused (`import_settings_missing`) rather than ignored, so a request never silently does less than
  it was told to. Settings that could not be applied are `settings_error`, and the import is reported all the same.
- **The default clone directory.** `settings.default_clone_dir` (Git section) is the exporting machine's, written `~/…`
  under its home directory. The inspection gives it as it resolves here (`default_clone_dir`, absent when the document
  carries none or the text is neither absolute nor starts with `~/`, which an import then leaves out;
  `foreign_default_clone_dir` is set when that text is absolute in the other operating system's style, so a client can
  say why) beside this machine's (`current_default_clone_dir`). Applying the settings with `git` listed writes it
  **before** any project is placed, so a project cloned or derived by the same import goes under the directory in effect
  after the choice; `apply_clone_dir: false`, or no `git` among the sections applied, keeps this machine's own (the
  other settings are applied without it, and the projects go under this machine's). `settings_applied` carries
  `default_clone_dir` only when it was written, and `clone_dir_applied` says so even where `settings_applied` is absent:
  the directory is written first, so it stays written when the rest of the settings then cannot be applied
  (`settings_error`). A failure to write it is `settings_error` too and leaves the rest of the settings unapplied. The
  inspection's `in_document_clone_dir` gives each project's offers under the document's directory (the same
  `exported_path`, and the clone-dependent choices worked out there), for the review to show whichever the user picks.
- **The language and the client's own settings.** `settings.interface_language` is applied through `update_settings`
  only when this build offers the tag (a tag it does not is skipped, the rest still apply and `settings_applied` carries
  no `interface_language`). `appearance`, `markdown_style`, `terminal_font_size`, `terminal_scroll_speed`, `session_order`,
  `run_in_background`, `show_menu_bar_icon` and `keyboard_shortcuts` are the one kind of setting the daemon does not apply: the
  client holds them, `{}` for the shortcuts meaning every shortcut at its default (which is what a client with none
  changed writes), and the daemon echoes them in `settings_applied` when the settings were applied, as they came
  (`terminal_font_size` rounded to a whole pixel, or dropped when it is no such number; `terminal_scroll_speed` dropped
  when it is no finite non-negative number), for the client to apply to
  itself, ignoring a value it does not know or a setting its platform lacks. The language is no
  client's own: the daemon applies it, and every window follows it.
- **The Agent accounts settings.** `accounts.agent_settings` (`auto_select_account`, `auto_switch_on_usage_limit`,
  `auto_start_quota_windows`, `provider_settings` and `agent_tags`) is applied with the accounts (`apply_accounts`),
  after the accounts, through the same path as `update_settings`, whatever `apply_settings` says;
  `accounts.agent_settings` of the inspection beside the values here lets a client show what applying would change, and
  `agent_settings_applied` / `agent_settings_error` of the result say what came of it. `provider_settings` is the user's
  explicit choices of the settings that are `exported` only (a setting never chosen for is not exported, so the
  importing machine keeps following its own default for it; an entry that names a provider or a setting this build does
  not declare as exported, or a value the setting does not take, is skipped, in the review as in the apply;
  `current_provider_settings` gives the value in effect here of the exported settings). `agent_tags` replaces the tags
  of each agent the document lists (normalised as `update_settings` does), an agent it does not list keeps its tags, a
  key for an agent this build does not know is skipped, and removed agents' tags travel too. A version 1 document
  carries these five in `settings`; the upgrade moves them here (see "Version"), so they are applied with the accounts
  and not with the settings.
- **In the result.** A project with no resolution is `left_out`. One whose directory cannot be obtained (the path is
  gone, a clone fails or its target exists, the choice has nothing to use) is `failed` with its `error`, and the rest
  carry on; its console is still created. A console that cannot be created (the disk is full, the data directory cannot
  be written) is `failed` with its `error` and no `console` id, its projects are `not_attempted`, and the next console
  is tried. The reply is `configuration_imported` in every one of these cases, with whatever was created before and
  after it, so a client never has to piece the outcome together from the broadcasts.
- **How long it takes.** Projects are placed one at a time, in document order, so a clone, which may run for minutes,
  holds one blocking thread and no document holds more. The reply therefore comes after the last clone has finished,
  which can be as long as all of them together (each is cut off after 30 minutes), and every console and project created
  meanwhile has already been broadcast. There is no request to cancel an import in progress.
- **Progress.** With an `import_id`, the daemon broadcasts `configuration_import_progress` as the import goes, so a
  client can show where it is while it waits for the reply. Once nothing can be refused any more, every item the
  import will handle is announced `waiting`, in the order they are handled: the default clone directory when it is
  to be written (`clone_dir`), each account that is not left out (an account that exists already is announced
  whatever was chosen for it, and goes straight to `done`), the Agent accounts settings when the document carries
  them (`agent_settings`), each console, each project that has a resolution, and the application settings when they
  are applied (`settings`); a project left out is never announced. Each item then moves to `creating` as the daemon
  starts on it (a project cloned is `cloning`) and ends `done` or `failed`, with the same `error` the result reports.
  A clone directory that cannot be written leaves the application settings unapplied, so `settings` is then `failed`
  with the same `error`, without having been `creating`. A console is `done` as soon as it is created, its projects
  following for themselves; one that cannot be created is `failed` and each of its announced projects
  `not_attempted`. The events are broadcast before the reply is sent, but each connection forwards broadcasts on a
  task of its own, so the last of them can reach a client after the reply: a client that has the reply ignores later
  progress for that `import_id`. None is sent for a request refused before anything is created. An `error` reply
  after events (a failure that is not one of the refusals above) ends the import, and the client drops its progress.

### Branches and worktrees bound to a session

Sessions store no branch or worktree. A local branch is **bound** to a session when its responsible-session record
names that session (see `BranchOriginInfo`) and it is still the branch the record was made for; a linked worktree is
bound when it has such a branch checked out. The sessions' projects say which repositories are looked in; a console
session has none.

A `SessionBranchItem` is `kind` (`worktree` or `branch`), `repository` (the repository's common directory), `branch`
(for a worktree, the branch it has checked out, null for a detached `HEAD`), `path` (a worktree's root; null for a
branch) — all three wire paths — `project` (the project of the item's session, or the removed project's for a
worktree bound to none), `session` (the branch's responsible session, null for a worktree a project's removal takes
although no session is bound to it), `state`, `uncommitted` (whether a worktree has modified or untracked files,
whatever its state; a status that cannot be read counts as changes; false where it was not read), `tip` (for a branch,
the full object id of the commit it points at; absent for a worktree and where it could not be read), `detail` and
`cause` (absent but for a `failed` item whose reason a client words itself: `project_folder_unknown` where whether the
worktree is or holds a project's folder could not be told, and `protected_folder` where the worktree is the home
directory, the root of a disk or a directory holding Octoboard's data; `detail` then says so in English). `state` is one
of:

| `state` | Meaning |
|---|---|
| `removable` | Goes without asking: a worktree with no modified or untracked files, or one whose directory is already gone, or a branch merged into its upstream (into the main worktree's `HEAD` when it has none) and checked out nowhere that stays |
| `uncommitted_changes` | A worktree with modified or untracked files |
| `submodules` | A worktree with initialized submodules |
| `unmerged` | A branch not merged as above |
| `checked_out` | A branch checked out in a worktree that stays: the main worktree, a worktree not bound, or a bound one that is kept |
| `locked` | A worktree locked with `git worktree lock` |
| `project_folder` | A worktree that is a project's folder, holds one, or holds a project's Git repository (see below) |
| `failed` | It could not be removed, or git could not say where it stands, or it is the home directory, the root of a disk or a directory holding Octoboard's data (`cause` `protected_folder`, see below), or whether it is or holds a project's folder could not be told (`cause` `project_folder_unknown`, see below); `detail` is git's message, why the move to the Trash failed, why it is protected, or that it could not be told |

Removal runs in the repository's common directory once none of the sessions that are still archived, or deleted, has a
process any more (it gives up waiting after 30 seconds), and only for those sessions; the removals of one repository run
one at a time. A `removable` worktree goes through `git worktree remove` and a branch no worktree left holds through
`git branch -d`, git itself making the final check. Only `uncommitted_changes`, `submodules`, `unmerged` and `locked`
items named in a request's `force_remove` go although git would refuse (`git worktree remove --force`, `git branch -D`,
`git worktree remove` forced twice for a lock), and only while they still stand as named: a `force_remove` entry is
`{kind, repository, branch, path, state, uncommitted, tip}`, the item as the user was shown it, and a worktree in
another state by then, or with uncommitted changes `uncommitted` did not show, is left, as is an unmerged branch whose
tip is no longer the `tip` named, so that commits made after the confirmation are not deleted with it. Every other state
is left whatever is asked. An agent's own archive forces nothing. `keep` takes entries of the same shape: the refused
items the confirmation listed and the user chose to keep, so that one still standing so is not reported; an unmerged
branch kept is reported again once its tip has moved. The main worktree is never removed. A failure leaves the item
where it is, unless it turns out to be gone all the same, and never fails the archive or deletion.

Whether a worktree is or holds a project's folder is told by device and inode, never by the paths' text, so a symbolic
link, a case-only respelling, a bind mount or a macOS firmlink naming the folder makes no difference. A worktree holding
the common directory of a project's Git repository, as a main worktree does that a linked worktree elsewhere works from,
counts as holding that project's folder. A project's path
with nothing at it, or that cannot be read for want of permission, is compared by its text instead, as written and,
where it resolves, as resolved, with the worktree's root; so is a root with nothing at it, which holds nothing else.
Any other path that cannot be resolved — a project's after an I/O error, on a file system that reports no inode, or
that gives no answer within a few seconds, and the worktree's root when it cannot be read or resolved — leaves the
worktree as if it held one: `failed`, with `cause` `project_folder_unknown` and `detail` saying that whether it is or
holds another project's folder could not be told, and reported as left. A worktree that is the home directory, the
root of a disk or a directory holding Octoboard's data is never removed either: `failed`, with `cause`
`protected_folder`, and reported as left; where the home directory or Octoboard's data directory cannot be resolved, the
worktree is kept as one of which it cannot be told (`project_folder_unknown`, `detail` naming which did not resolve).
A project's folder that holds the worktree, as one with its worktrees laid out inside it does, does not keep it. The same
holds for the worktrees a project's removal takes along (`inspect_project_removal`), which `delete_project` looks at
again just before it moves them to the Trash; a protected one there is not listed, and stays.

### Process trees

Agent CLIs run each shell command in a terminal session of their own, so what a command leaves running (a dev server, a
preview, a watcher) is outside the agent's own session. The daemon follows these processes itself, from the process
table, for every agent launch (`apps/daemon/src/processes/ledger/`), and stops everything attributed to a launch when
its agent process ends, before the session reads as having no process (so before an archive removes a worktree). These
requests put the ledger's view on the wire.

A project's **processes** are its trees no session owns: those left behind in it and those kept under it, listed by
`list_processes` with its `project_id` after its sessions' trees, with no `session_id`. Removing the project
(`delete_project`, or `delete_console` for each of its projects) stops them; `inspect_project_removal` lists them for
the confirmation.

A handoff, an account switch, a change of a session's model (`set_session_model`) and a change of its account's
sharing (`set_account_sharing`) carry a launch's processes over instead of stopping them: when the handoff's archive
ends the original's process, its trees become those of the receiving session's launch, and when a switch, a model
change or a sharing change ends the session's process, they are held for its relaunch and become that launch's once it
is registered. They are then listed with the receiving session's `session_id` and stopped when its process ends. What
nothing receives is stopped as before: a receiving session that has ended already, a daemon shutting down or
restarting, and a stop or wait that fails before the process went down. The one exception is a switch, a model change
or a sharing change that fails, for whatever reason, once it has ended the session's process (its relaunch does not
register or ends before it came up, among others; for a sharing change, the session is not resumed): what it carried,
and what a relaunch started meanwhile, is kept, as `keep_processes` keeps a tree, under the session's project, unless
the session is a console session or was archived meanwhile; a failed restart whose agent had already exited on its own
keeps nothing. An owner's `transfer_processes` tool moves chosen trees between two running sessions the same way, and
is refused (`session_already_starting`) while the other session is under a switch, a model change, a change of its
account's sharing or a handoff; a project's processes, which no session holds, cannot be handed to one.

Only what still runs once the agent has exited can be carried over: an agent may end processes of its own while it shuts
down (Codex stops its background terminals). So a switch, a model change or a sharing change lists the session's trees
before it ends the process and compares once the process is recorded down, and tells the relaunched session which trees
no longer run: each named by command, directory and ports, at most 8 and the rest counted. The list goes in the prompt to
continue when the session is continued (for an automatic switch that does not continue, in that switch's own message),
and otherwise in an Octoboard message written once the restart is over, whose turn owes no report. Nothing is said when
no tree ended, when the process table cannot be read, or when the restart fails.

A `ProcessTree` is a top process (one whose parent is not attributed to the same launch) and its attributed descendants:
`id` (`<pid>:<start>` of the top, what `stop_processes` and `keep_processes` name the tree by), `session_id` (absent for
a tree no session owns: a leftover or a kept tree), `kept` (the user kept the tree), `command` (the top's arguments
joined by spaces, at most 1024 bytes; empty when they could not be read), `cwd` (null when unknown), `cwd_missing` (the
top's working directory was removed), `started_at` (milliseconds since the Unix epoch), `process_count`, `memory_bytes`
(resident memory of the tree, summed), `ports` (the TCP ports the tree listens on, sorted), `http_ports` (present in
`processes_listed`, and in the MCP `get_session`'s processes: those of `ports` that answered an HTTP `HEAD /` on
loopback with a status other than `400` or `426`, the refusals of a debugger or a WebSocket server, so the ports a
browser can open; a port that served pages is asked again after a minute, one that did not after 15 seconds), `keepable`
(whether `keep_processes` can keep it) and `unkeepable_reason` (absent when it can). There are two reasons, both of a tree of a running launch
that ends with the session whatever keeps it. `agent_console` is a tree with a process attached to the agent's own
console: on Windows, where the agent runs on a pseudoconsole whose closing ends every process attached to it; never on
macOS or Linux, where what sits in the agent's own terminal session is not listed at all. `agent_command_group` (macOS and
Linux) is a tree with a process in the process group of a shell command its agent still runs, for an agent whose provider
declares `ends_command_groups_on_exit` (Claude Code, Codex and Grok Build), which ends the groups of those commands as it
exits: the group's leader is still running and descends from the agent (from Codex's private app server where the launch
has one) with no other group leader in between, so a process that started a group of its own is not in it. A tree with
processes of both kinds is `agent_console`. Trees are listed oldest first.

A **leftover** is a process of the daemon's user that no followed launch has and that is not kept, working in a removed
directory under a local project's directory (its `.worktrees/` included). The daemon's own direct children, Octoboard's
shell terminals among them, and whatever runs in the terminal sessions they lead are the user's and never leftovers.
Leftovers are only listed, never stopped automatically; `stop_processes` stops one on request, and `keep_processes`
keeps one, after which it is listed as kept. Git workflow settings configure no worktree location, so a project's
directory is the only one searched.

A tree id stays good after its top exits between a listing and the request that names it (a wrapper shell ended, and its
child, reparented, is now a top of its own): for every tree id a listing showed, the daemon remembers the members that
tree has had and their descendants observed by subsequent scans, for as long as they run, and the id then reaches those
of them that still qualify, with what descends from them. An id in `keep_process_ids` that reaches nothing is logged and
otherwise ignored.

What the ledger cannot follow: a helper that a kept process starts and that leaves both the kept process's terminal
session and its parent (a double fork into a session of its own) between two reads of the process table, a couple of
seconds apart, still carries the launch's tag and is stopped with the launch. A process whose environment cannot be read
(an Apple platform binary on macOS with SIP on, such as `/bin/sleep`) that a shell left running in the background is
never attributed when that shell exits before a read of the table has seen it: neither listed nor stopped with the
launch. A process that outlives `SIGKILL` (one in an uninterruptible sleep), or that the system refuses to end (one
running with more rights than the daemon), is tried again only after a few minutes or when another launch ends; a
`stop_processes` naming its tree tries at once, and names it in its reply's `not_stopped` when it is still running.

The archive confirmation lists the trees of every session the archive would end (the session alone, or the parent's
group) that have run for at least 30 seconds, asked as `inspect_session_branches` with `processes`, and lets the user
keep any of them (`keep_process_ids` of `archive_session`). Archives by a parent or an automatic report ask nobody:
every attributed process is stopped. A handoff's archive of the original asks nobody either, and its processes are
carried over.

### Daemon behaviour, per project

What `refresh_git_status` does for each of a console's projects, a few at a time, and what `pull_project_branch` and
`refresh_project_git_status` do for the one project each names; the daemon has no timer of its own for this, so no check
runs until a client asks, and a project already checked within the last minute is skipped entirely, except for
`pull_project_branch` and `refresh_project_git_status`, to which that one-minute floor does not apply (see
`refresh_git_status` above):

1. If the directory is not a git repository, broadcast `repository: false`, `activity: idle`, and stop. Such a
   directory also has its recorded `remote_url` cleared (broadcasting `project_upserted` if it was set) — but only
   when the directory itself can be seen: one that is missing or unreachable, such as on an unmounted volume, keeps
   the value, since it says nothing about the remote.
2. Once the check has run for about 400 ms (at once for a `pull_project_branch` or a `refresh_project_git_status`), set `activity` to `checking` and broadcast `project_git_status` (a check
   that ends sooner broadcasts only its result). That broadcast carries the branch, upstream,
   counts and error of the project's previous status (none before its first check), so the badge keeps showing them
   while the check runs; the check itself starts from a blank status, which the steps below fill in.
3. Read the repository's remotes with the URL each is configured with, `git config --get-regexp
   '^(remote\..*\.url|core\.sshcommand)$'` (all of `git`'s configuration, the same set `git remote` and `git fetch`
   read; the `core.sshCommand` it finds is the ssh of this check's fetch and fast-forward), and make the project's
   recorded `remote_url` the one that read gives (see "Records" above): when it differs from the stored value, write
   it and broadcast `project_upserted`. A read that fails, or an upstream that could not be read when it was needed to
   choose between remotes, leaves the stored value as it is; a read that fails also skips the fetch and records
   `git`'s message as `error`. This is the same call that tells which remote to fetch, not an extra one (a repository
   the call finds no remote in is asked once more, `git rev-parse --git-dir`, to tell it from a damaged `.git`; that
   confirmation covers only an empty result, since both commands search the parent directories, and what a damaged
   `.git` makes them read may come from the global configuration or an enclosing repository until it is repaired).
   Then, if the repository has no remote at all, skip the fetch — that is not an error. Otherwise run `git fetch
   --quiet` in the project's directory, in the environment "Git environment" describes (as is every `git` of these
   steps); a failure (offline, authentication, no upstream remote) records `error` and the check continues to the next
   step regardless, so the branch name and the last known numbers still show.
4. Read the local state in one call, `git status --porcelain=v2 --branch --untracked-files=no --ignore-submodules=all`,
   taking `branch`, `detached`, `upstream`, `ahead` and `behind` from its `# branch.*` header lines;
   `--untracked-files=no` skips enumerating the worktree's files and `--ignore-submodules=all` the status of every
   checked-out submodule, neither of which this step ever reads.
5. If `auto_pull_repositories` is on, the check is not one run for a `refresh_project_git_status` alone (a sweep's
   check that one started early is still the sweep's), and `upstream` is set, and `behind > 0`, and `ahead == 0`: set
   `activity` to `pulling` and broadcast, run `git merge --ff-only <upstream>`, then redo step 4 to pick up the new
   numbers. A failed merge records `error`; `git` itself refuses rather than clobbering local changes, which is why
   nothing here checks separately whether the worktree is clean. A check run for a `pull_project_branch` does not take
   this step: it does what that request describes instead, with the same `pulling` activity and re-read, answering the
   requests waiting on it. Only that pull stops at a failed fetch; steps 4 and 6 still run, so the status still carries
   the numbers read.
6. Set `activity` to `idle` and broadcast.

### Re-reading the branch header when refs change

The daemon watches each git project's refs, so a commit made by an agent session or in a terminal reaches the badge
without waiting for the next poll. A project counts as a git project the way step 1 does: it has `.git` in its own
directory, which for a linked worktree is a file naming its git directory. What is watched is the git directory's
`HEAD` and, in the repository's common directory, `packed-refs` and everything under `refs/heads` and `refs/remotes`,
so a fetch or push from a terminal is seen too; a repository in the reftable ref format keeps all of those in its
`reftable/` stacks instead, and what is watched there is each stack's `tables.list`, in the common directory and in
the worktree's git directory. The working tree is not watched. When the platform reports that it lost file events (a
queue overflow, a rescan request), every watched project is re-read the same way. A change is debounced for a few
hundred milliseconds and answered with step 4 alone, published as `project_git_status`: nothing is fetched, and only
what the read produced is merged into the project's status, so the `activity` and `error` of an overlapping check,
pull or push are kept (this includes the refs that check's own fetch or fast-forward writes). A read that fails
records its own `error` and leaves the branch and counts as they were. A project is re-read by one `git` at a time,
a change arriving meanwhile owing it one more read, and at most four projects are read at once. A project whose `.git`
has gone is not re-read; its next check reports `repository: false`. Projects are watched from daemon start, from
`add_project`, and from the first check that finds one that was not a repository before, until they are deleted;
each check and each watcher-driven re-read also re-watches a project whose layout has changed since (converted to the
reftable format, say). A watch is on a directory rather than its path, and on Linux and Windows it ends when that
directory is removed or renamed, or moves with it; so a removal or rename of a watched directory is logged and re-reads
the projects watching it, as does a `refs/` or `reftable/` directory made again where such a watch was, and that
re-read and each check set up again every watch that was lost, that could not be set up (inotify out of watches, say),
or that is on a directory since replaced at the same path (told by its inode or file id where the file system reports
one: `git refs migrate` rewriting `refs/`, a worktree removed and added again). Until then, and for a watch the
platform drops without saying so, the project is left to the client's poll.

### Fast-forwarding when the setting is turned on

An `update_settings` that actually turns `auto_pull_repositories` on fast-forwards, concurrently and right away, every
project already known to be behind its upstream, rather than leaving them to the next `refresh_git_status`. The
request is acked as soon as the work is started; what each project ends up at follows as `project_git_status`
broadcasts.

- **Nothing is fetched**: no step here goes to the remote. The `GitStatus` records the daemon holds are used only to
  pick which projects are worth visiting, so this pass is **not scoped to one console** the way
  `refresh_git_status` is: every project the daemon currently holds a status for is visited, including projects of
  consoles that are not currently shown. A project with no status yet has never been checked and is
  skipped — nothing is known to fast-forward it to.
- The **one-minute floor** on checks does not apply, since nothing contacts the remote, and the pass counts as no
  check of its own, so it never holds the next `refresh_git_status` off a project. The rule that a project is never
  worked on twice at once still holds across both: a project whose check is already running is skipped here and
  left to that check, which reads the setting itself (step 5), and while this pass is in a project a check of it is
  not started either.
- For each project visited, the gate is **re-read from the repository** before anything moves: step 4's local
  `git status` is run again and `upstream` set, `behind > 0`, `ahead == 0` re-applied to its fresh output, and the
  directory is confirmed to still be a git repository. A project failing any of those, and one whose re-read fails
  at all, is left alone with no broadcast — the previous check's `repository`, numbers and `error` stay as they
  were, for the next `refresh_git_status` to correct.
- Otherwise `activity` goes to `pulling` and is broadcast, `git merge --ff-only <upstream>` runs, step 4 is redone,
  and `activity` goes back to `idle` and is broadcast — as in step 5, including a refused merge recording `error`.
  An `error` the last check left is **not** cleared: it came from a step that contacted the remote, which this pass
  does not do.

Because a status is dropped only when its project or console is deleted, an `error` this pass records for a project
of a console no client is showing stays in the daemon's status for it until that console is refreshed again.

### Git environment

Every `git` the daemon runs in a project's repository or against its remote — the status check's fetch, `git status`
and fast-forward, `push_project_branch`, `switch_project_branch`, `restore_project_changes`, the reads of a project's
remote URL, every browse request, and cloning a project or probing a remote (`probe_git_remote`) — starts from the
user's own shell environment, so that it is their `git`, with their configuration and credentials, and is built the
same way:

- It is the `git` the snapshot's `PATH` resolves. For anything repeating or not asked for by a person — the status
  sweep, a browse request without `asked_by_person`, a tool call, the removal of branches and worktrees that follows an
  archive or a deletion, and `probe_git_remote` without `asked_by_person`, which is asked as the user types — that is
  the cached snapshot, up to an hour old and a failed one included. A request a person makes looks once more in a
  snapshot taken then where the first finds no `git`, so that retrying after installing it works: adding a local folder
  that does not exist yet, `push_project_branch`, `switch_project_branch`, `restore_project_changes`,
  `pull_project_branch`, `refresh_project_git_status`, `inspect_session_branches`, `inspect_project_removal`,
  `delete_project` as it finds out what goes along with the folder, and a browse request with `asked_by_person` (a
  client sets it on `list_project_branches` when a person opens a menu of the branches, and on `get_project_source` when
  a person asks for Git review again), and `probe_git_remote` with `asked_by_person` (a client sets it when a person
  presses Try again on the add-project form's failed check). Cloning looks in the launch snapshot first, and then in a
  fresh one. A `git` none of them finds is `binary_not_found` with `binary` `git`: in the reply, as a status's
  `error_code`, as a project source's `git_error_code`, or as the `reason_code` of `delete_project`'s
  `project_branches_not_determined`.

- It cannot prompt: `GIT_TERMINAL_PROMPT=0` and `GIT_SSH_COMMAND=ssh -oBatchMode=yes` turn a missing credential, an
  unknown host key or a passphrase-protected key with no agent into an immediate failure, and the askpass helpers are
  removed.
- A command that reaches a remote — the fetch, the push, the clone and the probe, and the fast-forward and the
  branch switch, which in a partial clone fetch what they lack from the promisor remote — runs the ssh `git` itself
  would pick instead of the plain one: the shell's `GIT_SSH_COMMAND`, else `core.sshCommand` (for the fetch, the push
  and the fast-forward from the repository's configuration, taken in the read of its remotes, or in one read of its
  own for a switch and for a fast-forward outside a check; for the clone and the probe from the system and global
  configuration), else the shell's `GIT_SSH`, else `ssh`. Where that program is `ssh` itself,
  `-oBatchMode=yes` is put in right after its name. Any other program (`plink`, a wrapper script, a command line
  starting with a variable assignment) runs as the user configured it, since it may not take the option; a prompt it
  opens is then ended by the command's time limit. A `core.sshCommand` that could not be read leaves the plain
  `ssh -oBatchMode=yes`. A `core.sshCommand` that only a conditional include (`includeIf "gitdir:"`,
  `hasconfig:`) supplies for the new repository is not seen by a clone, which reads the configuration from outside
  any repository, and is not used there; `GIT_SSH_COMMAND` or a global `core.sshCommand` is.
- Every `GIT_*` variable of the shell is removed except those that say which of the user's own material to use and how
  to reach a remote with it: `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM` and `GIT_CONFIG_NOSYSTEM` for their
  configuration, and `GIT_SSL_CAINFO`, `GIT_SSL_CAPATH`, `GIT_SSL_CERT`, `GIT_SSL_KEY`, `GIT_SSL_CERT_TYPE`,
  `GIT_SSL_KEY_TYPE`, `GIT_SSL_VERSION`, `GIT_SSL_CIPHER_LIST`, `GIT_PROXY_COMMAND`, `GIT_HTTP_PROXY_AUTHMETHOD`,
  `GIT_PROXY_SSL_CAINFO`, `GIT_PROXY_SSL_CERT` and `GIT_PROXY_SSL_KEY` for the certificates, keys, TLS settings and
  proxy helper of a connection, and `GIT_SSH_VARIANT`, which tells git how to call a `GIT_SSH` wrapper. That takes out
  everything that could point `git` at another repository, worktree, index, object store or ref namespace,
  configuration passed through the environment, and `GIT_SSL_NO_VERIFY`. Without it, a `GIT_DIR` exported in the shell
  would send a project's check to another repository and its fetch to that repository's remotes; with too little kept,
  a fetch that works from the user's shell fails here, and its message stays in the project's `error` for every later
  check. The shell's `GIT_SSH_COMMAND` and `GIT_SSH` are removed too, and are only read to choose the ssh of a command
  that reaches a remote, as above.
- Every command starts with `--no-pager`.
- A command that only reads also gets `GIT_OPTIONAL_LOCKS=0` and `-c diff.autoRefreshIndex=false`, so it never
  rewrites the index of a repository an agent is working in, and `-c core.fsmonitor=false`: a configured file-system
  monitor is a program `git` would start on anything that refreshes the index, run each time or, as `git`'s own monitor
  daemon, left running in the background after the command. A command that writes keeps the user's monitor, as the
  hooks it runs (a push's `pre-push` hook among them) would otherwise inherit the setting; only the restore and the
  branch cleanup (worktree and branch removal) turn it off for their writes too.

A clone, and the probe's own clone, run in the daemon's own working directory, as they name every path they work on.

### The extension library

Octoboard keeps the skill and plugin packages it hands to sessions in a library of its own, under
`~/.octoboard/extensions/`, never in a project or an agent account's configuration directory. Each stored version of a
package is a directory of its own, `<origin>/<name>/<version>/` (`<origin>` `marketplace`, `import` or `built-in`,
`<version>` `v-<version>` or `unversioned`), so several versions sit side by side; a package's files are never edited
once stored. A package's record names every stored version and the one new sessions are given (`current_version`);
`auto_update` is false for an imported package, which keeps the version it was imported with. Clients import, list,
read and delete packages with `import_extension`, `list_extensions`, `list_extension_files`, `read_extension_file` and
`delete_extension`, and hear of every change from an `extension_list` broadcast.

A package installed from a plugin marketplace (origin `marketplace`) is kept by its marketplace's name as well,
`marketplace/<marketplace>/<name>/<version>/`, and is named uniquely within that marketplace, so two marketplaces may
each offer a plugin of one name; its record names the marketplace (`marketplace`, cleared once the marketplace is
removed, and `marketplace_name`, kept). Marketplaces are added, refreshed, removed and their plugins listed and
installed with the requests above; a package is brought up to date with `install_extension_update`, or by itself where
its `auto_update` is on: the daemon reads every marketplace again and installs the newer versions once at start and
then once a day of wall-clock time. A new version is installed beside the old ones and made current, so that launches
from then on are given it while a running session keeps what its launch was given. Each launch that hands packages to a
session records the stored versions it gave (they stay its until its next launch), and a version that is not current
is removed, files and record, once every session it was given to is archived (or its record gone) and holds no
process: an interrupted session keeps it, since a resume may replay the first launch's role description, whose skill
index names the version's files. That is looked at when an update is installed, when a session's process ends, when a
session is archived, and every hour.

A package reaches a session through its assignment rules (`get_extension_rules`, `set_extension_rules`): a package has
zero or more, each matching sessions by console (every console, or one, whose package is then invisible to the other
consoles), by kind (console sessions, project sessions or both) and by agent (every agent, or a set); a session is given
a package when any of its rules matches it, and a package with none reaches no session. A package that is imported or installed from a marketplace is first given
one default rule, matching console and project sessions of every console and every agent (the choices "all" of the
rules dialog make), so it reaches every session until its rules are changed; a console tool call that names `rules`
replaces it in the same approval, an update keeps the package's rules, and a built-in package has its own default
rules (below). A package that is turned off
(`enabled` false, `set_extension_enabled`) reaches no session whatever its rules say, and keeps them for when it is
turned on again; every package can be turned off, a built-in one included, a skill package or a whole plugin as one.
A plugin's skills can also be turned off one by one (`set_extension_enabled` with `skill`, kept in `disabled_skills`): such
a skill is left out of what the launch is given, whichever way the agent takes it (the skill index, the skills directory,
or a plugin the agent loads whole), while the plugin's MCP servers and everything else it holds are given as before, so a
plugin with every skill off is still given. A provider that loads a plugin whole is given a copy of it in the session's
scratch space without the skills that are off (links to its entries, the library's files untouched), which the agent
loads as the plugin's root; the copy goes with the scratch space when the session ends. Every launch, resume and restart
resolves the packages afresh and gives the session the current version of each; a running session keeps what it was
launched with. What a session's agent takes of them is its provider's `capabilities.extensions`: skills it takes through
the fallback are listed in its role description (a console session's included, since its instruction file serves every
agent of the console alike) by name, description and the path of each `SKILL.md`, which the agent reads when the skill
fits its task; the MCP servers a plugin declares (its manifest's `mcpServers`, else its `.mcp.json`) are added to the
MCP configuration the launch injects, never under the name `octoboard` or one the agent's own configuration defines, the
plugin's root put in for a `${…_PLUGIN_ROOT}` reference; a whole plugin is given only to a provider that takes it
natively.

Octoboard ships built-in packages (origin `built_in`), versioned with the application: today one plugin,
`octoboard-orchestration`, whose skill tells a session that coordinates child sessions how to gather their branches on a
temporary integration branch. At start the daemon installs each into the library where it has no record, with its
default rules (for the orchestration plugin, one rule: project sessions of every console and agent), and where its
current version is not the application's, installs the application's version beside the stored ones and makes it
current, as an update does; its rules are left as they are, so a change the user made, or the removal of every rule
that switches the package off, survives an upgrade. The default rules are given once, when the package is first
recorded. A built-in package is never deleted (`delete_extension` refuses it; turning it off stops it reaching
sessions) and has no automatic updates.

### Scheduled tasks

A scheduled task is a session Octoboard starts on a schedule, handed `prompt` as its opening task: a console session of
`console_id` when `project_id` is null, else a project session of that project. This daemon stores the tasks and
computes when each next runs, runs each when it comes due and keeps a record of its recent runs; the requests above
list, create, change, turn on and off, delete and run them, and list their runs. Deleting a
console or a project deletes its tasks with it.

A `ScheduledTask` is `{id, console_id, project_id, launch, prompt, schedule, enabled, auto_archive, catch_up_hours, script, script_running,
created_at, updated_at, next_run_at, last_run_at, run_sessions}`. `next_run_at` is when the task next runs on its schedule, null for a
manual-only task, a one-off whose time has passed or a disabled task; `last_run_at` is when it last ran, null until it
first does; both are instants in milliseconds.

`updated_at` is stamped at every stored change of the task's definition (console, project, launch, prompt, schedule,
`auto_archive`, `catch_up_hours`, `script`) or
of `enabled`, the clearing of a deleted account from the task included, and is strictly greater than the task's previous
value, whatever the daemon's clock does: of two versions of one task, the one with the greater `updated_at` is the
later. The scheduler's moves of `next_run_at` and a recorded run's `last_run_at` leave it alone, and so does a request
that changes nothing (`set_scheduled_task_enabled` to the state the task is in), which answers with the task as it is.
A new task's `updated_at` equals its `created_at`.

`auto_archive` is the task's automatic-archiving switch, false for a task created without it and for every task stored
before it existed. It sits on the task, not in `launch`, and `update_scheduled_task` leaves it as it is when
`auto_archive` is absent (an update naming only it is a valid update). Its value as of a run decides that run: the
session the run starts is archived, as an `archive_session` of the user's archives it (its background processes are
stopped, except those marked Keep, and the branches bound to it are removed as far as they can be without forcing),
once its **first turn** ends while the session is not waiting on the user. A turn that stops on a permission prompt or a
question is not over: the session is archived only once that turn finally ends. A first turn that ends abnormally (the
account's usage limit, a failure, a cancel or a declined prompt: the session is shown paused) or while the session shows
a usage-limit dialog is not archived, and neither is any later turn: the first turn's end settles it once and for all. A
session that reports to a console session (`launch.bound_to`, when that session took it) is left to the existing rule,
which archives it on its `done` report with nothing open; the switch does nothing for it. A session that cannot be
archived then (it or a session bound to it is locked, or a session bound to it is not archived) is left as it is. The
switch is held in the daemon's memory for the session's running process: a daemon restart, a resume or a change of the
session's account before the first turn ends forgets it, and the session is left for the user.

`catch_up_hours` is how old, in hours, an occurrence the task missed may be and still be made up (see "When tasks
run" below): one of 0, 1, 6, 12, 24, 72 and 168, where 0 makes up nothing. It is 0 for a task created without it and for
every task stored before it existed, and sits on the task, not in `launch`; `update_scheduled_task` leaves it as it is
when `catch_up_hours` is absent. Its value when the scheduler passes over the task decides that pass. An older client
ignores the field.

`run_sessions` is the ids of the sessions the task's kept runs started (those whose outcome is `started`), most recent
run first, each once, leaving out a session the daemon no longer holds or that is archived. It is not stored: it is read
from the runs and the sessions each time a task is sent (`scheduled_tasks_listed`, `scheduled_task_saved`,
`scheduled_task_upserted`), and recording a run broadcasts `scheduled_task_upserted` (its `last_run_at` changes), so a
session a run has started is never missing from the task sent after it. A session archived or deleted later may stay
listed until the task is next sent, so a client that uses the list ignores a session it does not hold. A client can
tell which tasks have a session starting or working now from it and the sessions' statuses. An older client ignores
the field.

`script_running` is true while a run of the task is executing its script (see "The script step" below), and false
otherwise. Like `run_sessions` it is not stored, but the daemon's own knowledge: it is read each time a task is sent,
and `scheduled_task_upserted` is broadcast when a script starts and again when it ends. A task is **running** when its
`script_running` is true or a session one of its kept runs started is starting or working.

`launch` is the session's launch settings, `{title?, agent?, account?, model?, effort?, compatibility, bound_to?}`, each
with the rule `open_session` gives the field of the same name: an absent `title` names the session by default; an absent
`agent` resolves the agent at each run; `account`, `model` and `effort` are tri-state (absent inherits from the project,
else the console, at each run; `null` chooses the default account, or leaves the model or effort to the agent; a value
pins it; deleting the account a task's `account` names clears it, so the task inherits again, and broadcasts
`scheduled_task_upserted` for each task changed); `compatibility` holds the switches the session holds its own value for
(absent in a request holds none); `bound_to` is the console session a project task's session reports to, absent for
none, and dropped for a console task.

`schedule` is read in the local time zone of the daemon's machine, which `scheduled_tasks_listed` names (`time_zone`),
a tagged object by `kind`:

| `kind` | Fields | Runs |
|---|---|---|
| `once` | `run_at` | Once, at the instant `run_at` (milliseconds since the epoch) |
| `hourly` | `minute` (0 to 59) | Every hour at that minute past it, in every real hour across a daylight saving change |
| `daily` | `time` | Every day at `time`, `{hour, minute}` (0 to 23, 0 to 59) |
| `weekdays` | `time` | Monday to Friday at `time` |
| `weekly` | `time`, `days` | On each of `days` (`monday` … `sunday`, not empty; stored sorted, each once) at `time` |
| `monthly` | `day` (1 to 31), `time` | On day `day` of every month at `time`; a month without that day runs on its last day, so 31 is the last day of every month |
| `yearly` | `month` (1 to 12), `day` (1 to 31), `time` | On day `day` of month `month` every year at `time`; a day the month never has (30 February, 31 April) is refused, and 29 February runs on 28 February in a year without a 29th |
| `manual` | — | Only when run by hand |

A wall-clock time a daylight saving change skips runs as far past the change (02:30 on a night that jumps from 02:00 to
03:00 runs at 03:30); one it repeats runs at its first occurrence.

`create_scheduled_task` and `update_scheduled_task` trim `prompt` and `launch.title` and refuse, with nothing stored:

- a `script` whose text or path is blank with `field_required` (`field`: `script.text` or `script.path`), one with a
  `timeout_seconds` outside 1 to 86400 with `unreadable_request`, and one with a `condition` or a `source` `kind` the
  daemon does not know when the request is parsed (a path is stored trimmed; the text as written);
- a blank `prompt`, unless the task's script has the condition `never`, which starts no session and so needs none, one that is nothing but whitespace once its control and invisible characters are ignored, with
  `field_required` (`field`: `prompt`; a task stored with such a prompt before this was refused starts no session
  when it runs, and the run is recorded as failed with the same code), and a `weekly` schedule with no day with
  `field_required`
  (`field`: `days`);
- an hour, minute, month or day out of range (a `yearly` day past the end of its month included) with
  `unreadable_request`, and a `catch_up_hours` that is not one of 0, 1, 6, 12, 24, 72 and 168 with `unreadable_request`;
- a `once` time that is not in the future with `scheduled_time_passed` (by `update_scheduled_task` only when it gives
  `schedule`, so a one-off that has run can still be edited);
- an unknown `console_id` with `unknown_console`, and a `project_id` that names no project of that console with
  `unknown_project`;
- a `bound_to` that names no console session of the task's console that the daemon holds (a project session, a session
  of another console or an id with no session) with `unknown_session`; its status is not checked, since whether it can
  take a session is decided when the task runs;
- the launch settings as `open_session` refuses them before it records a session (the agent not available or not added,
  `unknown_account`, `account_disabled`, `invalid_launch_setting`, a compatibility switch the agent does not declare
  with `unreadable_request`, and the rest of its refusals), except that an account whose quota is used up or that is
  not logged in is not refused: that is decided when the task runs. A model or effort is stored normalised as a session
  records it.

**The script step.** `script` is null for a task whose runs start the session at once, else
`{source, condition, timeout_seconds}`:

- `source` is `{kind: "inline", text}`, script text run by the user's login shell (the program `$SHELL` names, else the
  user database's, else `/bin/sh`; as `-c <text>`) on macOS and Linux and on Windows by PowerShell found on the
  `PATH` (`pwsh.exe`, else `powershell.exe`, as `-NoProfile -Command <text>`), else Git for Windows' `bash.exe` (as
  `-c <text>`), else `cmd.exe` (as `/d /s /c <text>`), or `{kind: "file", path, args}`, the executable file at `path`
  started directly with `args` (absent holds none), with no shell in between. A `path` with a directory part (`./check.sh`,
  `bin/check`) that is relative is taken from the task's working directory (the project's, or the console's); an
  absolute `path` is used as it is; a leading `~/` is the user's home directory; a bare name (`make`) is looked up on the environment's `PATH` as a shell would; a script that cannot be started that way
  (a missing or non-executable file, on Windows a `.ps1` or other file that is not itself a program) fails the run;
- `condition` is what of the result starts the session: `always`, `exit_code_zero`, `exit_code_nonzero` (any other
  code, and a process a signal ended), `stdout_not_empty` (standard output held a byte other than ASCII whitespace at any point, including output that
  is longer than the 16 KB the run keeps) or
  `never` (the run only executes the script);
- `timeout_seconds` is how long the script may run, 1 to 86400; a request names it (the agents' tools leave it out for
  600, ten minutes).

A run of such a task executes the script first, in the project's directory for a project task and in the console's
directory for a console task, with the environment agents are launched with (the user's login shell's) plus
`OCTOBOARD_TASK_ID` (the task's id), `OCTOBOARD_RUN_ID` (the id the run will be recorded under),
`OCTOBOARD_TRIGGER` (`scheduled`, `catch_up` or `run_now`) and, for a project task only, `OCTOBOARD_PROJECT_DIR` (the
project's directory); it has no standard input. Run now and catch-up runs go through it the same way. The script is
killed, with everything it started in its process group (`SIGTERM` first, a short grace, then the kill), when its
timeout passes or the daemon stops; a process of the group still holding the output open after the script exited is
killed too. The last 16 KB of its standard output and of its standard error (`SCRIPT_OUTPUT_TAIL_BYTES`) are kept, as
text cut at a character boundary.

What the script came to is a `ScriptOutcome`, `{end, stdout_tail, stderr_tail, stdout_cut, stderr_cut,
condition_held}`: `end` is `{kind: "exited", code}` (`code` null when a signal ended it), `{kind: "timed_out"}` or
`{kind: "could_not_start", message}`; `stdout_cut` and `stderr_cut` say more was written than the tail holds;
`condition_held` is whether the task's `condition` holds for the result, false for a script that timed out or could not
start. A run's `outcome` then is:

- `started`, with `script` (the outcome) beside `session`, when the condition held and the session was started: it is
  handed `prompt` followed by a block that begins `--- Result of the script this task ran before starting this session
  ---` on a line of its own and gives `Exit code: <code>` (`none (the script was ended by a signal)` for a signal), then
  `Standard output:` and `Standard error:` each followed by the tail on the next lines, `(empty)` when there is none, and
  `(the last 16 KB; earlier output was cut)` after the name of a stream that was cut;
- `condition_not_met`, with `script`, when the script ended and the condition did not hold: no session is started, and
  the run is not a failure;
- `failed`, with the same `code`, `params` and `message` as ever and `script` where the script was executed: a script
  that timed out fails with `script_timed_out` (`timeout_seconds`), one that could not start with
  `script_could_not_start` (`detail`); a failure after the script ran its course (the account, the launch) carries its
  outcome too.

A run's `ran_at` is when it ended: after the script, for a task with one. The daemon's stop ends a running script like
it refuses a launch: a scheduled or catch-up run is not recorded and its occurrence is kept for the next daemon, a Run
now is recorded as failed with `daemon_shutting_down` and no script outcome: a stop leaves no `ScriptEnd`, and what
the script wrote before it is not kept. Automatic archiving applies to the session a run starts after the script, as
to any other (whether it applies is as the task had it when the run began).

A script can run for minutes, so the session is started from the task as it is when the script has ended: its prompt,
launch settings and `bound_to` are the ones it holds then, and a task deleted meanwhile starts no session and records no
run. The result block carries both tails as the run's `ScriptOutcome` keeps them, up to 16 KB each, nothing of them cut
again. Like any first task, the prompt with the block is given on the agent's command line where it fits beside the
launch's other arguments there, and written into the session as its first message otherwise, as it always is through
a script launcher on Windows (see "The first task" in
`docs/product/launching-agents.md`).

**Running a task.** A run starts the task's session as `open_session` opens one, in the task's console or project with
its launch settings, handing `prompt` as the opening task so the session comes up working, and waits until the launch
has settled; then it records the run. A run is refused by whatever refuses `open_session`, with these differences:

- the account is checked as a new session's is, whether the task names one or inherits it from its project or console:
  one that is turned off, used up or not logged in gives way, while automatic account selection is on, to the account
  the daemon picks for a new session that names none; with the setting off, or when that pick is not usable either, the
  run fails with the account's refusal (`account_disabled`, `account_quota_exhausted`, `account_not_signed_in`). An
  unattended run on an unusable account is recorded as failed rather than started to die;
- a `bound_to` console session that cannot take sessions at that moment (archived, deleted or still starting) leaves the
  session independent, and the run says so.

A refusal or a launch failure is recorded as a failed run, never sent as an `error`. The session is started as one a
user opens (`origin` `user`).

**When tasks run.** The daemon runs each enabled task whose `next_run_at` has come, and moves `next_run_at` to the
schedule's next occurrence after now (null for a one-off, which runs once) before the session is started, announcing
the task with `scheduled_task_upserted`; a run that comes due while the previous run's session is still at work starts
another session. A disabled task does not run on its schedule. At the daemon's start, each enabled task whose
`next_run_at` passed while it was not running is caught up once: its most recent missed occurrence runs, as a
`catch_up`, when it is no more than the task's `catch_up_hours` old, else nothing runs (always, for a window of 0);
either way `next_run_at` moves past now, so several missed occurrences never make more than one run. An occurrence a
running daemon reaches more than two minutes late (the machine was asleep) is caught up the same way, and a run on time
is not held to the window. A scheduled or catch-up run the daemon's stop refuses is not recorded, and the task keeps the
occurrence for the next daemon to catch up, which does so only within the window; a Run now refused after its `ack` is
recorded as failed with `daemon_shutting_down`.

A `ScheduledTaskRun` is `{id, task_id, ran_at, due_at, trigger, outcome}`. `ran_at` is when the run ended: its session
was started, it failed, or its script's condition did not hold; `due_at` is the occurrence the run stands for (a catch-up's is the missed one), null for a run now.
`trigger` is `scheduled`, `catch_up` or `run_now`. `outcome` is tagged by `kind`:

- `started`: `session`, the session started (which may since have been deleted), and `started_independent`, true when
  the task's `bound_to` console session could not take sessions (archived, deleted or still starting), so the session
  reports to none, and `script` (a `ScriptOutcome`, see "The script step" above) for a task with a script;
- `condition_not_met`: `script`, the outcome of a script that ended with its condition not holding, so that no session
  was started; not a failure;
- `failed`: `code`, `params` and `message`, as an `error` reply would carry the refusal or launch failure (`message` is
  its English account with the raw detail), and `script` where the task's script was executed. A code may be one a
  later daemon added.

The last 50 runs of each task are kept; deleting the task deletes them.

**The agents' tools.** A console session and a project coordinator (a project session that is not a worker) have the
operations as MCP tools of the same names, described under "The tools of each role" below. They run the functions the
control requests run, after limiting the call to the tasks of the caller's reach and, for the five that write, after
the user's approval (`session_request`, `auto_approve_scheduled_task_changes`); a worker has none of them.

### Shell terminals

A shell terminal is a plain shell the daemon runs for a project, beside its agent sessions, with no agent behind it
and nothing of Octoboard's injected into it. It is live state: held in memory, never in the store, and ending with
the daemon.

- **The shell** is the user's login shell (`$SHELL`; when it is unset, the shell the system user database records for
  the user, else `/bin/sh`), started as one (`-l`) on a PTY of its own in `cwd`. On Windows it is PowerShell 7
  (`pwsh.exe`), else Windows PowerShell (`powershell.exe`), else `cmd.exe`, the first of them on the `PATH`, started
  with no arguments on a pseudoconsole of its own; a `pwsh.exe` that is a Store app execution alias is started
  suspended, put into the terminal's jobs and then let run, so that what it starts stays in them. It starts in the
  environment an agent launch takes: the snapshot of the user's login shell, under the same rules for reusing one. A
  snapshot that cannot be taken does not refuse it: the shell then starts in the daemon's own environment, less the
  variables that mark an agent session (as the snapshot is filtered), and reads the user's profile itself. `TERM` is
  `xterm-256color` either way. None of the variables Octoboard sets for an agent's session (its id, the daemon's port,
  the hook, MCP and branch reporting) is set.
- **Where it starts** is checked when it is created: the project's own directory, or with `worktree` the project's
  place in that worktree, which must be one `get_project_source` lists for the project's repository and is checked
  against the repository again (see "Project sources"); with `path`, the folder below that place which the path names,
  a symbolic link to a folder inside the scope followed. `cwd` is that directory with its symbolic links resolved.
  Afterwards the shell goes wherever the user takes it, and `cwd` does not follow.
- **`title`** is the last title the shell set with OSC 0 or OSC 2, read from its output by the same rules as a
  session's terminal title: surrounding whitespace trimmed, the leading activity glyphs dropped, and a title holding
  a control character ignored. It is the shell's name, such as `zsh`, before the shell sets one or once what it sets
  is left blank by those rules; and the user's name for it once a client renames it, from then on fixed, which
  `renamed` says. The user's name is kept with the terminal across a restart of the daemon that leaves the shell
  running, and forgotten when the terminal is closed or its project removed.
- **`screen_inexact`** is `true` for a terminal whose shell a restart of the daemon left running in its holder: the
  daemon that took it over rebuilt the first paint from the last of the raw output the holder kept, which may differ
  from the shell's own screen until it redraws it, and resized the terminal one row smaller and back to have it do so.
  A terminal handed over by a planned stop, whose screen is restored as for `Session.screen_inexact`, keeps the flag
  only when the previous daemon had it set or the saved screen is marked inexact, and is resized one row smaller and
  back to redraw only in the latter case. It is absent for a terminal the daemon started itself, and lasts as long as
  the terminal does.
- **`holder_link`** is `"pending"` while the holder that runs the shell runs but the daemon cannot link to it, as for
  `Session.holder_link`: the shell goes on, unreachable, and the record is kept; it is absent again once the holder is
  linked to, and the terminal ends with its holder. A terminal whose holder a start cannot link to is not listed until
  the holder is linked to.
- **`busy`** is judged twice a second while the shell runs: the shell is busy when the terminal's foreground process
  group is not the shell's own, or when a descendant of the shell still has the terminal open as its stdin, stdout or
  stderr, which covers a job left in the background (a server, say) but not a helper the prompt keeps with all three
  streams redirected away from the terminal (a prompt's git status daemon, say). A descendant whose descriptors the
  daemon may not inspect, or more descendants than one check will look at, make the shell busy too, because what
  cannot be ruled out is asked about. A shell at
  its prompt with nothing started is not busy. A client asks before closing a busy terminal and closes an idle one
  without asking; one that asks before quitting while sessions run counts busy terminals too, never idle or exited
  ones. A record is broadcast only when `busy` changes.
- **A shell that exits on its own** (`exit`, a crash) leaves its terminal with `state` `exited` and `busy` false,
  broadcast as `shell_terminal_upserted`. Its output stays replayable on the terminal socket until a client closes
  the terminal.
- **A terminal ends**, broadcast as `shell_terminal_deleted`, when a client closes it, when its project is removed
  (`delete_project`, or `delete_console` for each of its projects; unlike a running session, a running shell does not
  hold a removal up; a removal that moves the folder to the Trash ends them before the move, except while a planned stop hands the
  terminals over: the shells cannot be ended then, so the folder is moved under them and the next daemon ends them), and when the daemon exits
  on `shutdown`, `POST /shutdown` or a termination signal. A planned stop (`planned_stop`, `POST /planned-stop`,
  `POST /restart`) ends none: each terminal, running or exited, is left to its holder with its record for the next
  daemon to put back. A shell still running is sent `SIGHUP`, as a terminal closing
  sends, which an interactive shell passes on to its jobs; one still there three seconds later is killed with its
  process group. On Windows its console is closed instead, which asks every process on it to end, and what is still
  there three seconds later is killed with the terminal's jobs. Then the terminal is hung up: the daemon closes its side
  of the PTY, so a job still on it (one left running by a shell that exited, or sent off with `nohup` or `disown`) loses
  its terminal, and nothing of the terminal, its output included, is kept. If the daemon goes down on an internal
  failure, the shells' process groups are killed along with the agents'.
- A project may have any number of terminals. Each is attached to on `GET /ws/term/:session` by its `id`.

A shell terminal runs whatever a client types, as the daemon's own user, one request away for any client. That is no
new kind of exposure on a daemon that already lets anything local type into an agent's terminal, and it is one more
reason the daemon never listens beyond loopback (see "Constraint: access from another machine goes through SSH" in
`docs/architecture.md`).

### Uploading a pasted image in parts

`save_pasted_image` carries an image of up to 10 MiB in one frame, about 13.4 MB base64-encoded, and the daemon hears
nothing else from the client while that frame arrives: on a slow uplink it can take longer than the 45 seconds of
silence after which the connection is dropped (see "The heartbeat"). A client on such a link uploads the image in
parts instead:

1. `create_pasted_image_upload` (`session`, `size`) is answered with `pasted_image_upload_created` and its `upload`
   handle, after the same checks of the session as the save makes.
2. `write_pasted_image_part` (`upload`, `offset`, `data`) adds each part, at most 1 MiB decoded, in order: `offset` is
   the bytes received so far. Parts are taken in the order their frames arrive, so a client may send the next one
   before the `ack` of the last. A frame counts as a sign of life only once it has arrived whole, so a client sizes
   parts to arrive well within the 45 seconds on its link: a 1 MiB part, about 1.4 MB as sent, takes some 44 seconds
   at 256 kbit/s, where 256 KiB parts take some 11.
3. `save_pasted_image` with `upload` in place of `data` writes the file and is answered with `pasted_image_saved`,
   exactly as the single-frame request is, with the same formats, size limit and refusals.

The size limit, formats and file are those of the single-frame request, which stays for clients that send the image
whole. The parts are held in memory by the connection that sent them, and nothing reaches the disk before the save:
an upload that is not completed leaves nothing behind. It is dropped by `delete_pasted_image_upload`, by any refusal of
one of its requests (a frame of one whose fields do not read, a part that does not continue where the received bytes end or runs past `size`, a save before all
`size` bytes arrived: `upload_parts_mismatch`), 60 seconds after its creation or its latest part with no part since, and with its
connection. A request for an upload that is gone is `upload_unavailable`, and the client uploads again. A connection
holds at most two image uploads at once, and every connection's image uploads together at most 64 MiB of declared
sizes; past either, `create_pasted_image_upload` is refused with `limit_exceeded` (`image_uploads`, `image_upload_bytes`).

A daemon that predates these requests answers them with `unreadable_request`, and a client falls back to
`save_pasted_image` with `data`.

### Attaching a file

A client that shares no file system with the daemon (a phone) hands a session a file by uploading it to the daemon's
host and putting the path it is answered with into what it sends the agent, which reads the file with its own tools.
An image meant for the agent to take as an image is not attached this way: it keeps `save_pasted_image`, whose path
every agent takes as an attached image (and an image segment of `send_message`'s `segments`). A daemon that takes attachments says so with
`snapshot.attachments` (`max_bytes`, `max_part_bytes`); one that predates them sends no such field and answers the
requests with `unreadable_request`, and a client offers no way to attach a file.

1. `create_attachment_upload` (`session`, `name`, `size`) is answered with `attachment_upload_created` and its `upload`
   handle, after the same checks of the session as a pasted image's. `size` is 1 byte to 100 MiB; `name` is the file's
   name where it came from.
2. `write_attachment_part` (`upload`, `offset`, `data`) adds each part, at most 1 MiB decoded, in order, exactly as
   `write_pasted_image_part` does (see "Uploading a pasted image in parts" for sizing parts within the 45 seconds of
   silence on a slow link).
3. `save_attachment` (`session`, `upload`) saves the file and is answered with `attachment_saved` and its absolute
   `path`.

The parts are written as they arrive to a hidden spool file in the session's scratch directory,
`~/.octoboard/run/<session>/attachments/`, readable by its owner alone, and the save renames it to its name there, so
the file keeps those permissions. An upload that is not saved leaves nothing behind: it is dropped, and its spool
file removed, on the same occasions as an image upload (`delete_attachment_upload`, any refusal of one of its requests,
60 seconds with no part, the connection closing). The saved file is removed with the scratch directory, when the
session's process ends or at the next daemon start for a session that start does not take over.

The name is a safe form of `name`: its last part after any `/` or `\`; each character other than a letter or digit (of
any script), `.`, `-` or `_` becomes `_`, a run of them one; no `.`, `-` or `_` at its start and no `.` or `_` at its
end; a Windows device name (`CON`, `NUL`, `COM1`, …, whatever its extension) is given a leading `_`; at most 120
characters and 200 bytes of UTF-8, cut from the end of the stem on a character boundary so that an extension of up to
16 characters, its dot included (with a `.tar` before it), stays; and `attachment` where nothing is left. It therefore never leaves the directory, never holds whitespace, quotes or
anything else an agent's path detection or a shell splits on, and the path can be put into a message bare. Where a file
of that name is there already, the save numbers it before its extension (`report-2.pdf`, `logs-3.tar.gz`).

A connection holds at most two attachment uploads at once, and every connection's attachment uploads together at most
512 MiB of declared sizes, apart from the image uploads' limits; past either, `create_attachment_upload` is refused with
`limit_exceeded` (`attachment_uploads`, `attachment_upload_bytes`). The handles of attachment and image uploads are
apart: one family's request naming the other's upload is `upload_unavailable`.

### Answering a session's prompts

While a session waits on the user (`status: "waiting_user"`), its agent shows a prompt in its terminal: a tool permission
prompt, or the questions of its own ask-the-user tool. Where the session's provider declares that kind in
`capabilities.interactions`, the daemon publishes the prompt as `Session.interaction`, carried by every
`session_upserted` and `snapshot` like any field of the session; a client offers its own answer form for it and falls
back to the terminal while it is absent or of a `kind` it does not know.

- **When it is there.** Only while the session is shown `waiting_user`, and only once the daemon has recognised the
  prompt on the agent's screen and matched it to a tool call the agent's hooks reported. A prompt in a state that cannot
  be answered as it stands (half answered in the terminal, an option layout the daemon does not know) is not published.
  Each prompt recognised gets a new `id`; one that changes is published again under a new one. For an agent whose prompt
  cannot be read back off the screen once a key went into it (a selection drawn in colour alone), a prompt typed into
  since the daemon first saw it is not published, and is not published again while it stays up.
- **What it holds.** `permission`: the agent's `tool` name, its feed `category`, a one-line `title`, the agent's own
  `detail`, the call's `input` (each string cut at 4 KiB, `input_truncated` then `true`) and the `choices` the prompt
  offers whose effect the daemon can tell: an option that has the agent record a permission rule, for the session or in
  its settings, is `allow_remember` or `deny_remember`; one that switches the agent's permission mode is left out and
  answered only in the terminal. A choice with `text:
  "optional"` can carry text for the agent. `question`: the questions with their options, whether each takes several
  options, whether a written answer is taken `instead` of options or `with` them, and whether the questions can be
  dismissed. An interaction never takes more than 32 KiB; a larger one is not published.
- **Answering.** `answer_interaction` names the `id`; the daemon checks the answer against the prompt (`field_required`
  or `unreadable_request` for one that does not fit), then presses it into the terminal key by key, each chosen from the
  screen as it then stands and written only while it still shows what the key was chosen for and nothing has been
  typed into the terminal since the prompt was published; keys the agent's screen tells nothing between are chosen
  together and written as one. It answers `ack` once the prompt is seen gone. A prompt
  answered in the terminal meanwhile, replaced, or typed into is refused with `interaction_not_waiting`; a press that
  cannot be completed with `interaction_answer_failed`, also broadcast as a `session_notice`, and the prompt is left for
  the terminal.
- **The hand coming down.** Once a published prompt is seen gone from the screen, whoever answered it, the interaction
  is withdrawn and the session is put back to `working`; what the agent does next (running the tool, a decline that
  ends its turn) moves it on from there. A session request's hand stays up (see `docs/product/session-requests.md`).

How each agent's prompts are read and pressed is in `docs/product/pending-interactions.md`.

### Slash commands and images

`send_command` writes a slash command for the agent to run, where `send_message` would guard a leading `/` so that it
reaches the model as text. It goes through the same queue, holds and draft preservation as `send_message`, always into
the terminal (a provider's own message server would send it to the model as text). Where the agent's completion offers a
different command than the one written, which the Enter would run, or its list says it has no command of that name, the
command is cleared from the input box and refused, with `command_not_recognised` in the first case and
`command_not_found` in the second. A command with no arguments is refused with `provider_unsupported` (`slash_commands`)
for an agent with no measured way to clear its input box: Ctrl-U a line at a time, or a key that empties the whole box
at its idle prompt, pressed once and never mid-turn. Where the agent's first Enter on a lone `/name` takes its
completion rather than running it, a space is typed after the command, only while the agent's list is read up, and the
Enter follows only once that list is read closed; otherwise the command is left in the box unsent.

`send_message`'s image segments place images in the message's text: each is a path `save_pasted_image` answered for
this session (`unreadable_request`, `field: segments`, otherwise). Delivery hands the message's pieces (texts and images)
in their order to the session's provider. A provider whose own message server takes images gets them there, as items in
that order (Codex). Otherwise the terminal takes them: where the provider keeps an image pasted between texts where it
was pasted, the texts and image paths are pasted in their order, else the images first and then the text; each path is
pasted into the input box on its own, the daemon waiting for the agent to show it attached before the next paste, and
then the Enter. Which providers keep images in place is in `docs/agent-cli-reference.md`, "Images in the order they were placed". Neither a command nor a message with images is carried to another process of
the session or to the next daemon as plain text: one still queued when its images are gone is refused, as is a command
that could only be written beside text the input box holds and that could not be cleared (`message_not_written` for the
sender, and a notice of the same code to the session); a command the agent would have run as another is refused with
`command_not_recognised`, and one it has none of with `command_not_found` (the error, and a notice of the same code); one
queued at a planned stop is dropped (logged only), and one a handoff cannot forward as text is dropped with a
`handoff_messages_dropped` notice. See `docs/product/message-delivery.md`.

### Session skills

`list_session_skills` lists what a client offers when the user types the agent's `capabilities.skill_mention.prefix`
(Claude Code `/`, only at the start of the message; Codex `$`, at the start or after whitespace). Each `SessionSkill`
is `{name, description?}`: `name` is what follows the prefix (`review`, `plugin:skill`, `dir:command` for a nested
custom command) and `description` is the one the skill's own file gives, left out when it gives none. The list is sorted
by name with each name once, the first of a clash winning (Claude Code: the user level, then the project, nearest
first, then plugins; Codex: nearest first). Only skills and Claude Code's custom commands (`.claude/commands`, plugins'
`commands`) are listed, never an agent's built-in commands or Codex's custom prompts. Claude Code's skill is named by its
directory, a command by its path below `commands` with `:` between directories, and its plugin skills and commands are
listed for each enabled plugin as `<plugin>:<name>`, the extension library's skills its launch would be given as
`octoboard-skills:<name>` and its plugins' skills and commands as `<plugin>:<name>` (the plugin named as its manifest
names it, its skills turned off left out) and, where the session's launch reads Codex as a compatibility source,
Codex's skills and prompts as `codex-compat:<name>`; a skill with `user-invocable: false` is left out. Codex lists
a project's skills whether or not Codex trusts the project, and names a skill by the `name` of its `SKILL.md` front
matter, else by its directory; the extension library's skills reach a Codex session only through its skill index, so
none is listed for it. The scan runs against the session's own account and working directory and is bounded
(an entry cap and a deadline): one that runs out of its entries answers what it found, and a directory that does not
answer within five seconds refuses the request with `session_skills_timed_out`. An account directory the agent's variable
cannot name is refused as the session's launch refuses it, never answered with the default account's skills.

### The composer queue

Each session that is not archived has a queue of the user's messages waiting to be sent into it, kept by the daemon and
shared by every client: a client puts a message on it (`create_queued_message`), edits, moves, re-modes, sends or
withdraws it, and every client is sent the whole queue on each change (`session_message_queue`) and with `snapshot`
(`message_queues`). The text a person is still editing is not on it: that stays in the client that edits it.

```
QueuedMessage { id, segments: MessageSegment[], command,
                mode: "when_idle"|"manual",
                state: "waiting"|"sending",
                failure?: { kind: "not_delivered"|"refused", code, params, message },
                created_at }
MessageSegment { kind: "text", text }
             | { kind: "mention", mention: "file"|"directory"|"session", label, content }
             | { kind: "image", path }
             | { kind: "file", path }
```

- **Segments.** `segments` are the message in the order the user wrote it, never empty, neighbouring texts joined and
  no text empty: text; a mention, a chip that shows `label` (a file's or directory's name, a session's title) and
  stands for `content` (the full project-relative path, in single quotes where it holds whitespace; a session's id); an
  image, by its path; and a file, by its path, written as the path bare or in single quotes as a POSIX shell quotes it.
  What is written of the message as text is each text as it is, each mention's `content` and each file's path, in
  order; its images are handed to its provider in their place among them (see "Slash commands and images"). A command
  holds one text, the command. A message an earlier daemon queued was given its segments by the store's migration:
  its images first, then its text, then its files on a line of their own, as it was sent then. A client shows a segment of a `kind` or `mention` it does not
  know by nothing it can act on; it never sends it back changed.

- **Mode.** `when_idle` messages are sent by the daemon once the session is idle (paused included), its writes are held
  by nothing and it waits on nobody: the first `when_idle` message in queue order, one per idle, skipping `manual`
  ones, which wait in place until the user sends them. A `when_idle` message never resumes a session: it waits while
  the session has no process. Sending now is an action (`send_queued_message`, or `create_queued_message` with
  `mode: "now"`), not a stored mode; `Session.send_mode` is the default for new messages.
- **Sending.** A message is handed to the session's message delivery exactly as `send_message` (or, with `command`,
  `send_command`) hands the user's message, so its holds, draft preservation, reshaping and notices apply unchanged.
  While it is handed over it reads `sending`: it can no longer be edited, and can be withdrawn
  only while it waits on a resume or delivery holds it queued, not while it is being handed over or written. Once
  written it leaves the queue. A send now on a session with no process resumes it, and hands the message over once
  the session can take one; a resumed session that ends again before it takes the message puts it back with
  `failure.kind` `refused` (`session_not_running`), its mode kept. A message that delivery held and dropped unwritten
  (the session's process ended, a relaunch or a handoff took its queue) comes back `waiting`, with no failure and its
  mode kept. After a slash command from the queue, sent at an idle or sent now, the next `when_idle` message goes at the next idle
  once a turn has shown, or, since a command may start none (or start one whose report comes a moment late), once the
  session still reads idle five seconds after the command was written.
- **Not carried out.** Where delivery reports a message it took from the queue as not carried out (the notices
  `message_not_taken`, `message_not_sent`, `message_not_delivered`, `message_diverted_by_view`,
  `message_cleared_after_cancel`, `message_given_back_unsent`, `message_dropped_at_cancel` and
  `message_maybe_dropped_at_cancel` about it, or `queued_messages_dropped` for one written only in part), the message
  comes back to its place in the queue, switched to `manual`, with `failure.kind` `not_delivered` and that notice's
  code; it is never sent again by itself, since the agent may have taken it after all. Where the notice is later
  withdrawn (the agent reported taking it), a message still as it came back leaves the queue again. A message delivery
  refuses once it holds it (`message_not_written`, `message_refused`, `command_not_recognised`, `command_not_found`),
  a send now included, comes back the same way, switched to `manual`, with `failure.kind` `refused`. A send now
  refused before delivery holds it (at the hand-over: the session waits for the user, say) sets `failure.kind`
  `refused` and keeps the message's mode; the daemon's own dispatch at an idle leaves a message waiting where the
  refusal may pass (the session waits for the user, shows its trust confirmation, has no process, or the daemon is
  stopping) and otherwise switches it to `manual` with the refusal. Editing, re-moding or sending the message clears
  `failure`.
- **Files.** The images and the files a message names that were saved for the session (`save_pasted_image`,
  `save_attachment`) are moved, when the message is queued, into the session's composer directory,
  `~/.octoboard/composer/<session>/`, readable by its owner alone, and the message carries their new paths; for an
  interrupted session, those requests save straight into it. The files are in place before the queue shows the
  message, and moved back where they were when the queue refuses the request; a file another request moved first, or a path
  named more than once, refuses it with `unreadable_request` (`field: segments`). A
  withdrawn message's files, and those an edit drops, are deleted, but only the ones its own create or update moved in
  (which the daemon keeps with the stored message, across a restart),
  and none of a message that was written already (one back as `not_delivered`), whose files the agent may still read;
  the files of a sent message stay, and the directory goes when the session is deleted.
- **Transfer.** `transfer_queued_message` moves a waiting message to another session's queue; where the message is
  held by delivery unwritten it is taken out as `withdraw_queued_message` takes it. A `when_idle` message goes at the
  target's idle, as one queued there does. Its images and files in the source's composer directory are copied into the
  target's, each into the subdirectory of its kind (images in `pasted`, files in `attachments`; names claimed as when
  queued), and owned by the new message, so withdrawing it there deletes
  them; the source's own are removed as a withdrawal removes them, so those of a message written already
  (back as `not_delivered`) stay with the source. A path outside the composer directory is kept as it is, and never
  owned. The content is checked as `create_queued_message` checks it, against the target's agent.
- **Lifetime.** The queue and `send_mode` are stored with the session: they survive a daemon restart and the session's
  interruption, a message `sending` at a restart coming back `waiting`, and `when_idle` messages go again once the
  session is resumed and idle. Archiving the session drops its queue and hands each message's content back in a
  `queued_message_discarded` notice. At a planned stop, a queued message delivery has not yet written comes back to
  the queue rather than being carried to the next daemon as text.

A daemon that predates the queue sends no `message_queues` in its `snapshot` and refuses the requests with
`unreadable_request`; a client then offers no queue.

### Following a session's conversation

A client that shows a session's conversation as it happens subscribes to it with `subscribe_session_conversation` and is
sent the changes as they are read from the agent's own record (the one `read_session_history` reads), for as long as the
connection lives or until `unsubscribe_session_conversation`. Nothing is stored and nothing of it is part of `snapshot`:
the daemon reads a conversation only while a connection follows it, shares that one reading between the connections that
follow the same session, and drops it when the last of them leaves or the session is deleted. A session with no record yet
is an empty conversation that is looked for until it appears.

**Entries.** The conversation is a list of entries in order. Each is `{seq, turn, at?, kind, …}`:

- `seq` is the entry's position under the current `epoch`, from 0: an entry is named by it in `updated` and in a page's
  `before`.
- `turn` counts from 1. A `user` or `octoboard` entry opens a turn and what follows it shares its number; entries before
  the first of those are turn 0.
- `at` is when the record dated the entry, in milliseconds since the epoch, and is absent where the record gives no time.
- `kind` says what the entry is, and decides its other fields. **A client ignores an entry whose `kind` it does not know**
  (later daemons of the same generation may add kinds), and a value of `category` it does not know reads as `other`, and
  one of `status` as `running` (a later daemon may add a state in which the call has not ended, such as waiting for
  approval).

| `kind` | Fields |
|---|---|
| `user` | `text`: what the user typed (a slash command as typed, `/name args`) |
| `octoboard` | `text`: a message Octoboard wrote into the session (a brief, a parent session's instruction, a report, shared information, a notice), told apart as `read_session_history` tells it |
| `assistant` | `text`: text the agent wrote, a progress note on the way as much as its answer |
| `tool_call` | `call_id`, `name` (the tool as the agent names it), `category` (`command`, `file_edit`, `file_read`, `search`, `web`, `mcp`, `subagent` or `other`), `title?` (one line saying what it does: the command, the file, the query), `input` (the agent's input as JSON, each string longer than 16 KiB cut, and `input_truncated` true when one was), `paths` (the files the call changed, each as the agent spells it: not checked, and possibly relative to the session's working directory; empty for a call that changed none), `changes?` (the change the call proposes to each file, as the agent's provider reads it from the call and, once it has one, its result, in the order the call names the files; a declined or failed call keeps the change it proposed, which may not have been made, so a file can be in `changes` and not in `paths`; left out for a call that proposes no change to a file or whose change the provider cannot read: each `{path, patch, truncated?}`, `path` spelled as the agent spells it, as in `paths`, `patch` the hunks of a unified diff with no file headers (`@@ -a,b +c,d @@` lines, each followed by its lines marked ` `, `-` or `+`, and `\ No newline at end of file` markers), numbered as in the file where the agent's record gives the numbers, and where it does not, each text the call changes (a replaced text, a patch's chunk) numbered as starting at line 1; the patches of one call together take at most 64 KiB, a hunk past that is cut at a line with its counts made to match, or to its header alone when not even one line fits, and the files after it are listed with an empty `patch`, each with `truncated` true), `status` (`running`, `completed`, `failed`, or `declined` for a call that was not allowed to run, the user or a permission rule having declined it), `output?` (what the call gave back, its first and last 8 KiB when longer, with `output_truncated` true), `exit_code?` (of a command) |
| `todos` | `items`: the agent's todo list as it stands after this entry, whole, each `{text, status}` with the agent's own status word (`pending`, `in_progress`, `completed` or `cancelled`) |
| `compaction` | `summary?`: the agent compacted its context here, with the summary it wrote where its record keeps one |

The agent's reasoning is not an entry. A tool call is one entry that its result later updates (`updated`, the whole entry,
`status` and `output` filled in); a subagent's own conversation is not followed, only the call that started it.

**Epoch, pages and replacement.** `epoch` names the conversation as read: it changes (and the daemon sends
`session_conversation_replaced`) when what a client holds no longer holds, which is when the agent went back to an earlier
point of the conversation, rewrote its record (compaction in some agents) or started another file, and when the record
was replaced. A replacement carries the latest page; the client discards the session's entries and pending ones and
takes it as they are. Events and replies carry their `epoch`, and a client drops one of an epoch other than the one it
holds (a replacement excepted). Within an epoch an event can repeat what a reply or an earlier event gave (a repeated
`subscribe_session_conversation` or a connection that lagged is sent the conversation again while its earlier events are
still arriving), so an `appended` entry whose `seq` the client already holds replaces that entry, and an entry is never
held twice. A page is the latest `limit` entries (50 when absent, at
most 200) and also at most 1 MiB of serialized entries, with at least one entry; `has_earlier` says there are more before
it, and `read_session_conversation` with the `seq` of the earliest entry held as `before` reads the page before it. After
`session_conversation_replaced` or a fresh `session_conversation_subscribed` the entries held are the page sent, and the
client's earlier `before` of another epoch answers an empty page. The daemon sends a connection that lags
behind one `session_conversation_replaced`, and splits a `session_conversation_changed` that would carry more than 1 MiB
of entries into several. A conversation read again that holds the same entries as before (the daemon found the files
anew) keeps its `epoch` and sends nothing but a change of `pending`. The daemon looks for the files a conversation is
read from again when the session's agent session id, account directory or recorded path changes, at once, and otherwise
every few seconds while it finds none and every fifteen seconds while it reads them cleanly, so a new file the agent
starts on its own (a Codex thread that was reverted) is picked up within that interval.

If the daemon cannot go on following a conversation (the session was deleted, or it failed while reading it), it sends
the connections that follow it `session_conversation_ended` and ends their subscriptions: nothing is sent for the
session any more, and the place the subscription held among the sixteen is free. A read error ends nothing: the read is
tried again at the next look, or, after a first read that failed part-way, once the file has changed. A client that
still wants the conversation subscribes again (a deleted session then answers `unknown_session`). A
`read_session_conversation` after the event is `conversation_not_followed`, and so is one the daemon takes once it has
stopped following the conversation, in which case `session_conversation_ended` follows that reply. A connection's own
`unsubscribe_session_conversation` sends no such event.

**Pending entries.** `pending` holds what the agent is still producing that its record does not hold yet: entries in the
shape of the others without a `seq`, shown after the conversation's entries, and replaced whole each time they change.
An entry the record then holds takes the pending one's place, in the `appended` of the same or a later event.

**What each agent supplies.** It depends on what the agent writes to its own record, and is no promise about what it will
write.

| Agent | Tool calls | Text |
|---|---|---|
| Claude Code | Appear before they run (`running`), a result updates them | Whole blocks only: its record writes a text block when it is complete, so there is no text in progress |
| Codex | A call Codex records once it is over (a command, a file change, an MCP call) appears complete, with its result; a call Codex records when the model makes it (a code-mode `exec`, a patch, a subagent call) is `running` until its output, and one left without output is settled when its turn ends (`failed` when the turn was cut off or ended in an error, `completed` otherwise) | Whole entries only. The live notifications of Codex's app server are not used (a known limitation), so there is no text in progress |
| Grok Build | Appear when the model call that made them ends, with its text and before its tools run, and are `running` until the tool's result line; a call's `failed` status comes from the update log it writes beside the record | Whole entries only: it writes a model call's text when the call ends, so there is none in progress. The update log, written a few tens of milliseconds after the record, shows (`pending`) only that short interval and a failed status |

### Browsing a project

The browse requests — `get_project_source`, `list_project_dir`, `search_project_files`, `search_project_content`, `read_project_file`, `read_path_link`, `read_file_range`, `list_project_changes`,
`read_project_change`, `read_project_change_bodies`, `list_project_branches`, `compare_project_branches`,
`read_project_comparison_change`, `read_project_comparison_change_bodies`, `list_project_commits`,
`read_project_commit_change`, `read_project_commit_change_bodies` and `read_reply_part` — read a project's files, their Git versions, a
worktree's changes, the changes between two branches and the commits a branch made since it forked on demand, for a
client showing them. Their replies
go to the asking socket only: nothing about them is broadcast, nothing is kept for a later client, and none of it is
part of `snapshot`, which carries no file content at all.

Every browse request re-resolves its project from the store and its worktree from the repository as they stand at
that moment. A client names a project by id and a worktree by the id `project_source` gave it, never by a directory:
nothing a client sends is used as a path to read from, apart from the relative `path` inside the project. `read_path_link` is the exception: it resolves the path of a terminal's text by the rules of `probe_path_links`, which reach any file on the host that the daemon's user can read, by a path the client sends (an absolute path, `~` and a separator, or one relative to the project's roots), and never a directory a client named; so is the path-link form of `read_file_range`. The rules refuse, before that place is touched, a network or device path (a UNC path or a device namespace on Windows, `/net` on Unix, on macOS also `/home`, `/System/Volumes/Data/home` and `/Network/Servers`), also where a symbolic link on the way leads to one, and what the system could launch is never opened, only read.

```
ProjectSourceInfo { project, root, resolved_root, root_id, git: GitSourceInfo?, git_error?,
                    git_error_code? }  // left out when there is none, where `git_error` is null
GitSourceInfo     { repository, common_dir, worktree, scope, worktrees: WorktreeInfo[] }
WorktreeInfo      { id, root, main, head?, branch?, scope_present, scope_cause? }
BrowseEntry       { name, kind: "file"|"directory"|"symlink"|"other", size?, version?,
                    target?: "file"|"directory"|"other"|"missing"|"outside",
                    ignored?: true }  // present only when Git ignores the entry
ContentSource     = { kind: "live", root_id, version }
                  | { kind: "index", worktree, blob }
                  | { kind: "commit", commit, branch?, blob }
FileContent       { size, kind: "text"|"binary", media_type?, text?, data? }
ChangeEntry       = { group: "staged"|"unstaged"|"untracked"|"committed", old: ChangeSide, new: ChangeSide, stats?: LineStats }
                  | { group: "conflicted", path, conflict }
LineStats         { added, removed }
ChangeSide        = { state: "present", path, kind: "file"|"symlink"|"submodule", source: ContentSource }
                  | { state: "absent" }
                  | { state: "out_of_scope", repository_path }
SideRead          = { state: "present", path, kind, source: ContentSource, file: FileContent? }
                  | { state: "absent" }
                  | { state: "out_of_scope" }
BranchInfo        { name, commit, upstream?, origin? }
UpstreamInfo      { name, commit }
BranchOriginInfo  { responsible_session, responsible_title, responsible_since }
ComparisonEndpoint { branch, commit, remote?, empty? }
CommitChanges     { commit, parent?, subject, changes: ChangeEntry[] }
```

#### Project sources

`root` is the project's path as stored, as a wire path; `resolved_root` is the directory it resolves to with its
symbolic links followed, which is the directory every live read of the project is held inside. A project associated
through a link therefore reads where the link points, and the stored path stays as the user chose it. `root_id` is
that directory's identity on its filesystem — its device and inode numbers, with its creation time where the
filesystem records one: it stays the same across a rename and changes when the directory is removed and another put in
its place. The other identities below are built the same way.

`git` describes the Git repository holding the project's directory, or is null when there is none. The daemon looks
for a `.git` entry in the directory and then in each directory above it, stopping below the home directory: the
home directory itself is never taken for a project's repository unless it is the project's own directory, so a home
directory kept under version control does not turn every ordinary project under it into a subdirectory of that
repository. When a `.git` is found but `git` cannot read the repository or list its worktrees (it is not installed,
the directory belongs to another user, the repository is damaged), `git` is null and `git_error` carries the reason,
`git`'s own message where there is one; a client shows Git review as unavailable either way, and the files can still be
browsed. `git_error_code` is the code of that failure, for a client to word it itself, and is left out for every
failure but one: `binary_not_found`, when the user's `git` cannot be found (see "Git environment"), whose `binary` is
always `git`. A browse request that needs `git` in such a repository (a Git read, or a listing scoped to a
`worktree`) is refused with that same `binary_not_found`, and with `git_unavailable` for the other failures.

- `repository` is the repository's identity (that of its common git directory, `common_dir`), the same for every
  worktree of it.
- `worktree` is the identity of the worktree holding the project's directory — the checkout the directory is in,
  which may be a linked worktree, never whichever one has some branch checked out.
- `scope` is the project's directory relative to that worktree's root, as a wire path: empty for a project at the
  root, `packages/ui` for a project associated with that subdirectory. Git review of the project stays inside it.
- `worktrees` lists every worktree of the repository that is there now, the one holding the project included: each one's
  `id`, its `root`, whether it is the `main` worktree, the commit at its `HEAD` (null before the first commit), the
  branch checked out (a wire path, null when `HEAD` is detached; an unborn branch is named, with a null commit),
  `scope_present`, whether the project's scope is a directory in it reached through no symbolic link (see below), and,
  when it is not, `scope_cause`: why, in the vocabulary of `source_unavailable`'s `cause` (`missing`, `link`,
  `not_a_directory`, or `other` for any other failure to read it), or `permission_denied` when the system denied reading
  it. A bare main repository, and a worktree `git` reports as prunable, are not listed.

A worktree's id is the identity of its own git directory — the common directory for the main worktree,
`<common>/worktrees/<name>` for a linked one — and is checked against the repository again on every request that
names it: the worktree must still be listed and its `.git` must still lead back to that git directory. A worktree
that was removed, one whose path now holds another checkout, and one removed and added again (which gets a new git
directory) are all `worktree_unavailable` under their old id. With `worktree`, a live read or listing is scoped to
the project's `scope` inside that worktree, never to the worktree's root. The scope there must be exactly that
directory: one that does not exist, and one reached through a symbolic link (`packages/ui` a link to `.` in that
worktree, which would otherwise widen the scope to the whole worktree without anyone choosing it), are both
`source_unavailable`. Choosing a worktree changes only where that request reads: it checks nothing out and moves no
session.

#### Wire paths

A path inside a project, an entry name, a branch name and the paths shown in `ProjectSourceInfo` all travel in one
canonical text form, because a file name is bytes and a JSON string is not. A name's bytes are in the host's native
encoding: the file name's own bytes on Unix; on Windows the WTF-8 encoding of its UTF-16 name, so a valid Unicode name
is its UTF-8 and an unpaired surrogate is three escaped bytes. The form is valid UTF-8 as itself, except that `%` is
written `%25`, and each byte that is not part of valid UTF-8 as `%XX` in upper-case hexadecimal. The form is the name's
identity — two names are equal exactly when their forms are — and it is not display text: a client shows a name by
decoding the form to bytes and reading them as UTF-8 with replacement characters, and sends back the form it was given.
The daemon refuses with `invalid_path` a path not in the canonical form (a lower-case escape, an escape of a byte that
needed none), an absolute one, and one with an empty, `.` or `..` component or a NUL; the empty path is the project's
directory itself. A component the host cannot name (on Windows a backslash, a colon, a reserved device name such as
`CON` or `NUL`, a trailing dot or space) is no reason to refuse a path that only travels to Git: such a path Git holds
is listed among a project's changes and read from the index or a commit like any other, and a branch of such a name is
switched to. Only where the path is looked up on the disk (a live listing or read, an open or a reveal) is it refused
with `invalid_path`, since nothing on that disk has it. On macOS the file system stores only UTF-8 names, so a name that
is not UTF-8 is met only inside Git — in the index or a commit — and is read from there like any other.

The `path` param of a browse `error` is the request's own `path`, relative to the project's directory, whatever source
was read — except where the error is about the directory the request is scoped to (`source_unavailable`, and a
`permission_denied` on that directory), whose `path` is that directory's absolute path.

#### Reading

A live read or listing resolves the path inside its scope directory with every symbolic link followed. A link that stays
inside is read through; one that leads outside is `outside_scope` and nothing behind it is read; one that leads nowhere,
or round in a loop, is `file_not_found`. The resolved path has no link left in it, and it is opened refusing a link in
any of its components, so a link swapped in after the check makes the request `source_changed` instead of redirecting
it; a listing reads the directory it opened, not the path again. This holds on macOS and on Linux 5.6 and later; on
Windows the lexical path is opened as a reparse point and the opened handle's final path must equal the resolved scope
joined with the path, else the request is `source_changed`; elsewhere only the last component is held to it. A FIFO, a
socket or a device is `unsupported_file_type` from its metadata and is never read; one swapped in after that check is
opened without blocking and refused before anything is read from it. The file's identity, size, modification and change
times are compared before and after the read, and a file that changed in between is `source_changed`, never a body
stitched from bytes on either side of the change. A program writing the file in place can still leave it, for a moment,
half written; a read in that moment returns the file as it then is, as any reader would. `version` is the file's device
and inode numbers, size, and modification and change times at the read, as one opaque string, compared whole and never
parsed: two equal versions mean nothing about the file changed between the two reads. A read from disk has no deadline
of its own: a volume that stops answering holds the read until it answers or fails.

An index read looks up the path's entry in the worktree's index, and a branch or commit read looks up the path in the
commit's tree, both by listing exactly that path — never through a revision expression a file name could take part
in. A path that is a directory there, a symbolic link, a submodule, or an index entry with conflicting stages is
`unsupported_file_type`. A branch is a name below `refs/heads/`; it is checked as a reference name before anything is
read, so `main~1`, `main^`, `@{-1}` and the like are `invalid_branch_name`, not revisions, and it is looked up as
exactly `refs/heads/<name>` — never another reference that happens to end the same way — and resolved to the commit at
its tip, which the reply reports. A commit is accepted only as the full object id of a commit in the repository's
object format: a shorter prefix and the id of a tag are `invalid_commit`. `blob` is the id of the object whose bytes
were returned, and no replacement object stands in for it: the same id always names the same content.

`file` carries the body whole. `kind` is `text` when the bytes are valid UTF-8 with no NUL byte and JSON escaping at
most doubles them, and the body is then in `text`, as a string; anything else is `binary`, its bytes base64-encoded in
`data`, and the daemon never decodes it as text. The doubling rule keeps a file made mostly of control characters —
each of which JSON writes as six bytes — out of `text`; a log with colour escapes stays text. `media_type` is set only
for a binary body, as a hint from its first bytes, for the image formats the daemon recognises (`image/png`,
`image/jpeg`, `image/gif`, `image/webp`, `image/bmp`, `image/x-icon`, `image/avif`), and is null otherwise — an SVG,
being text, arrives as text with no `media_type`. `size` is the body's length in bytes.

A listing names each entry once, in byte order of the names' wire forms, with its `kind`. `size` is a regular file's
size and `version` the `version` a live read of it would report while it stays as it is, so a client holding a file's
body can tell from a listing alone whether it has changed since, a rewrite of the same size included. `target` says
what a symbolic link resolves to — a file, a directory, something else, nothing (`missing`) or something outside the
scope (`outside`, not looked at further). `complete` is false when the listing stopped at a
budget, and the entries then are those read before it stopped, not a chosen subset; it is false too when an entry
could not be read, which is then left out.

#### Ignored entries

An entry is ignored when Git would ignore it for the repository the entry is in: every `.gitignore` level,
`.git/info/exclude` and the user's global excludes, as `git check-ignore` and `git ls-files --ignored` apply them,
so a tracked file is never ignored and everything inside an ignored folder is. A `project_dir` entry carries
`ignored: true` when it is, and a project outside a repository has none. A project below the repository's root is
judged by the whole repository, and one that is itself ignored (or inside an ignored folder) has every untracked
entry ignored (a tracked file in it is not marked).
A folder that is a repository of its own (a submodule, a clone inside the project) is judged by that repository's
rules, in a listing and in a search alike.

A listing asks `git check-ignore` about its entries, once (more only for over a thousand names, or about 96 KiB of them;
24 KiB on Windows, whose command line holds less), within 5 s for all of its runs. A folder's answer is remembered (32
folders, at most 30 s) and reused while its entries' names and kinds, the index, `info/exclude` and the `.gitignore`
files from the repository's root down to the folder are as they were; a change to the global excludes file is therefore
seen within 30 s. A search asks `git ls-files --others --ignored --directory` for the project's repository, and once
more for each repository nested in it that its traversal enters, together within 2 s counted from the start of the
search (inside its 5 s), at most 4 MiB of output and 100,000 paths.

Both are advisory: a `git` that cannot be run, fails, or runs past its deadline or budget leaves everything not
ignored instead of failing the read, and a search that way does not say `complete: false`, since it holds more
paths than it should rather than fewer. Only a cancel ends the read. Known limitations: `git` is run with
`core.precomposeUnicode` off so that its names can be compared with the directory's own, so a pattern with
non-ASCII text matches only a name in the same Unicode form as the pattern; and a search that finds a nested
repository only after its 2 s are spent judges it by the repository around it.

#### Searching file names

`search_project_files` searches the project's own directory and all real subdirectories, including hidden entries,
and ignored ones when `include_ignored` is true (otherwise ignored files, and ignored folders with all beneath them,
are not matched or entered; see "Ignored entries"), excluding every entry, with all beneath it, whose name is one of
those `docs/product/project-pane.md`'s "What is listed" section leaves out (`.git` and the files an operating system
leaves in folders, such as `.DS_Store`). It matches only the basename, read as UTF-8 with replacement characters,
against the trimmed query using Unicode lowercase on both. An empty or whitespace-only query matches all files, with
the same traversal and result budgets. Returned paths retain their canonical wire encoding; their byte order is the
result order.

Directory symbolic links are not traversed, preventing cycles and duplicate subtrees. A symbolic link to a regular
file is a result only when its target stays inside the project. Files are named without reading their bodies.
The traversal uses the same no-follow directory opens as ordinary live reads. An unreadable entry or subtree makes
`complete` false while other subtrees continue; failure to open the project root fails the request.

The scan stops with `complete: false` at the traversal, depth, result, path-byte or elapsed-time budgets below.
Results are the matches reached before stopping, sorted afterwards, rather than the first matches of a complete
sorted traversal. Cancellation is checked between entries. Elapsed time is also checked between entries, so an
individual filesystem operation on a stalled volume can outlast the time budget. A search reserves the reply
memory of one directory listing and that of its ignored paths (see "Browse budgets").

#### Searching file contents

`search_project_content` scans the files afresh on every search; nothing is indexed. It walks the project's directory,
or the `directory` within it, on several threads, leaving out what Git ignores unless `include_ignored` is true (every
`.gitignore` level, `.git/info/exclude` and the user's global excludes, applied by ripgrep's `ignore` library rather than
by `git`: unlike "Ignored entries", a tracked file that matches an ignore pattern is left out too, and an ignore file
that cannot be read or does not parse has its rules left out without making the search incomplete), and the names `search_project_files`
leaves out, with all beneath them. A `directory` Git ignores is searched all the same, since the client asked for that
folder; within it, the ignore rules still leave out what they match below it. A symbolic link is never followed or
searched, so a search never reaches outside the project, and a file inside it that a link points at is found under its
own path; a `directory` with a link anywhere on its path is refused (`unsupported_file_type` with `file_type`
`symlink`, or `outside_scope` for one leading out of the project). Each file is opened refusing a link in any component
of its path. A file is searched line by line, a `\r\n` ending a line as a `\n` does (so a pattern's `$` matches before
either); one in which a NUL byte turns up is binary and yields nothing, whatever it matched before. A file over 50 MiB
is skipped without making the search incomplete, and one that grows while it is read is read to 50 MiB; a file with a
line over 2 MiB cannot be searched and makes the search incomplete. A match is never empty: a pattern that can only
match nothing finds no line. An empty query finds nothing.

A glob of `file_mask` with no `/` matches the file's name; one with a `/` matches the file's path relative to the project,
even when `directory` limits the search, a leading `/` dropped. `*` and `?` do not cross a `/` (`**` does), and matching
is case-sensitive. A file must match one of the globs without `!`, when there are any, and none of those with `!`.

The request is answered with `ack` once the `search`, the project, the directory, the pattern and the file mask have been
checked; each refusal comes before it, as an `error` with the request's `id`. Matching lines then follow as
`project_content_matches`, sent in batches as they are found: a batch goes once it holds 500 lines or 128 KiB of text,
or once its first line has waited 100 ms, so the first results arrive while the scan goes on. The search ends with
`project_content_search_ended`, whatever stops it after the `ack`, a failure included: an acknowledged search is never
answered with an `error`. A search given up for a newer one in its slot, or whose connection closed, stops at once and
sends nothing more, not even `request_superseded`; a client that moved on drops whatever event names a `search` it no
longer shows.

The bounds, each of which ends the search with `complete: false` and names itself in `stopped_by`: 10 s (`time`),
20,000 matches (`matches`; the line that would pass it is not sent), 2 GiB of files read (`bytes_read`) and 8 MiB of
events sent (`result_bytes`); see "Browse budgets". A file or folder that cannot be read makes `complete` false without a
`stopped_by` while the search goes on, apart from a `.gitignore` file, which is skipped as Git skips it. Time and cancellation are checked between files, between the reads of one, and
while a batch waits for room on the reply queue (a client slow to read its socket): a search still waiting at its time
ends with `time`, and one superseded while it waits sends nothing more. While it waits it gives its read slot back, and
its threads stop reading until it has taken the slot back (see
"Reads at once, daemon-wide" in "Browse budgets"). A filesystem operation that stalls can still hold a search past its time.

#### Telling a stale reply from a current one

A reply says exactly what it answers: `project`, `worktree` and `path` echo the request — a comparison's `left` and
`right` with the commits they were resolved to — and `source` (or `root_id`) identifies the directory, the index or the
commit the content came from and the version or object read. A client that
has since moved to another project, worktree, mode, file or comparison discards a reply that no longer matches what it
shows, and discards by request `id` as well: a request that finished just before a newer one in its slot arrived is
still answered with its real reply. Two kinds of change stay distinct: a reconnect, after which a client asks again
for everything it shows because the daemon keeps nothing from an earlier connection; and a change of content, which no
`snapshot` reports — an agent staging, committing or overwriting a file changes `version`, `blob` or `commit` in the
next reply, and nothing else.

#### Changes and comparisons

`list_project_changes` lists a worktree's uncommitted changes and `read_project_change` reads one of them for its diff;
`compare_project_branches` lists the changes between two branches and `read_project_comparison_change` reads one of
those (see "Comparing two branches" below). `read_project_change_bodies` and `read_project_comparison_change_bodies`
read the whole bodies such a diff was made from (see "Reading a change's bodies" below).

A change is identified by its group and both of its sides, not by a path alone:

- `staged` compares the commit at `HEAD` (the old side) with the worktree's index (the new side), and `unstaged` the
  index with the files on disk. `untracked` is a file on disk that Git neither tracks nor ignores; its old side is
  absent, so it is new content, never compared with an index entry it does not have. A file staged and changed again
  since is two changes, one per group, each read against its own baseline.
- A present side's `path` is a wire path relative to the project's directory, as every browse `path` is, and its
  `source` is the version listed: a commit's blob, the index's blob, or the file on disk with its `version`.
- An absent side — the old side of an added file, the new side of a deleted one, every old side before the first commit
  — carries no path at all, so it can never be resolved to a live file of the same name.
- A side whose path lies outside the project's scope (a rename into the project from elsewhere in the repository, or out
  of it) is `out_of_scope`, distinct from absent, and carries its `repository_path` — relative to the repository's root,
  since no path relative to the project can name it — for display only: no body is read for it, and no patch is made for
  the change, since a patch would carry that side's content in its hunks. That is a staged rename. A rename on disk is
  paired only for a path added with intent to add (`git add -N`); across the boundary, only its half inside the project
  is listed, as the unstaged deletion or addition it is there, and it is read alone.
- A present side's `kind` says what is there: a regular file, a symbolic link or a submodule. A directory is no side of
  a change: a path that is a directory in a source is absent there, and a change never reads what lies below its paths.
  Only a file side's body can be read; the patch shows a link's target as text and a submodule as its commit, the way
  `git` writes them. A type change — a file that became a link, say — is one change whose two sides have different
  kinds, and its patch holds two sections: the old side's removal and the new side's addition.
- A path in conflict is not a two-sided change. It is listed as `conflicted`, with its `path` and its `conflict` —
  `both_modified`, `both_added`, `both_deleted`, `added_by_us`, `added_by_them`, `deleted_by_us` or `deleted_by_them` —
  and is read as a live file with `read_project_file`, which shows its conflict markers. Read as a change, it is refused
  with `unsupported_file_type` (`unmerged`).

The listing is one `git status` of the whole worktree, so its entries all come from one reading of the index and a
rename is found against the rest of the repository. An entry is kept when either of its sides is inside the project's
scope; the project's directory itself is not inside it. Files the repository ignores are not changes and are not listed,
as `git status` does not list them; `list_project_dir` still shows them. A submodule's own uncommitted work belongs to
that repository: only a submodule checked out at another commit than the index records is a change here. The changes of
the project's scope are listed even when its directory is not on disk in that worktree, since a deletion is read from
the index and `HEAD`, never from the disk. A disk side is what is on disk when the list is made, reached through no
symbolic link — what lies beyond a link is, to Git, not there — and its `source` carries the `version` a live read of it
would report while it stays as it is. A list over its budget is cut and carries `complete: false`, as a listing does: at
most 10,000 entries or 2 MiB of paths as sent, the entries `git status` gave first.

A listed change carries `stats`, the lines it adds and removes (`added`, `removed`), for a change of files inside the
project; it is absent where the daemon does not count, and a client shows nothing then. The counts of a staged and an
unstaged change are `git diff --numstat` (`--cached` for the staged ones, submodules ignored), a comparison's are
`git diff-tree --numstat` and a commit's `git log --numstat`, each run beside the listing's own read, limited to the
project's directory and with rename detection on, so a rename counts only what changed on top of it and an unstaged
change counts against the index. The listing detects renames over the whole tree and a count run only within the
project's directory, so a count is kept only for a change of the same shape: a rename's for a change with the same source
and destination, and any other for a change that is no rename. Counts are advisory: a run that fails, prints past its
output budget or runs past its own deadline (5 s, not the `git` deadline, so that a slow run is dropped and the listing
returns at once) leaves the listing without counts and never fails it. An untracked file has no diff, so it is counted
from the disk, every line an addition, by the same rule `lines` counts (an unterminated last line counts); one over the
file body budget, one whose content looks binary the way `git` judges it (a NUL in its first 8000 bytes; its
`.gitattributes` are not consulted, so a file marked binary or `-diff` still gets a count) and every file past the
untracked-count budget are left uncounted. Never counted: a binary file (`git` prints `-`), a link, a submodule, a type
change, and a change with a side outside the project (a rename across its boundary), whose count would draw on content
outside it. A change of nothing but a mode, or a pure rename, counts 0 and 0.

`read_project_change` reads the change at the paths it names as they are when it is read; a side named absent is looked
up at the other side's path, so an addition that has since become a modification reads as one. A staged change is read
against the commit at `HEAD`, resolved first and named in the reply's `head` (the empty tree before the first commit; a
`HEAD` that names no commit otherwise is `git_failed`): its old side comes from that commit and its new side from the
index. An unstaged change's old side comes from the index — a path added with intent to add holds nothing there yet, and
its old side is `absent` — and its new side from the disk. A side no longer there is `absent`, and no side is ever read
from the disk in place of the index or a commit. The patch is made by `git diff` over exactly those paths and nothing
below them, with rename detection on and its presentation fixed whatever the user's configuration says, and the reply
carries the `source` of both sides it was made from; with both sides absent there is nothing to compare, and the patch
is empty. The index entries and the file on disk are looked at again once the patch is made, and a reply that may mix
versions is refused with `source_changed`; reading it again gets a consistent copy. A reply whose sources differ from
the listing's is the newer state, not an error: a change staged again, committed or overwritten since the listing reads
as it is now, and the next listing agrees with it.

A side's `file` is its body, carried only where no patch shows the content: the in-scope side of a change that crosses
the project's boundary, an untracked file, and both file sides of a binary change, whose patch `git` writes as one line.
A text change's content is in its patch alone. A present file side also carries `lines`, the number of lines its content
holds: the newlines in it, and one more when the last line is unterminated, so an empty side is 0. It is counted of the
very blob the patch was made from, so a hunk whose `start + count - 1` equals it is one that reaches that side's end,
and since the lines past a patch's last hunk are the same on both sides, one count is enough to tell how long that run
is. It is `null` where the daemon read no content for the side: a link or a submodule, every absent or out-of-scope
side, and a side read from the disk unless its body is carried, and either side of a patch with no hunk that no body is
carried for (a change of mode alone, a pure rename), where no separator bar needs a count. A patch with no hunk whose
bodies the reply does carry — a binary change — counts both sides from them all the same. A disk side is not counted
from the disk on purpose: `git` numbers the lines of its cleaned content (a configured clean filter, such as Git LFS's),
which the file's own lines need not match. The listing carries no `lines`, since it reads no content; its entries'
`stats` are counted apart, as above. A reply that carries a side's body counts the body's bytes; for a file side that is
an object of the index or a commit, whose patch shows its
content, one `git grep --no-textconv --no-color -G -c -e '' <old-blob> <new-blob> --` counts both blobs at once, named
by bare object id, as `<id>:<count>` per blob (an empty blob prints no line, and when neither blob prints one `git`
exits 1, which is not a failure). It takes no pathspec, so nothing of the worktree is searched and
`GIT_LITERAL_PATHSPECS` stays set. `--no-color` is the flag that cannot be left out: with `color.grep` set to `always`
the output wraps the id and the `:` in escape sequences, which no parse of `<id>:<count>` survives and which would turn
the read into `git_failed`; `--no-textconv` is `git grep`'s default and only guards against that changing; `-G` takes
the pattern type out of the user's hands, since a configured `grep.patternType` of `perl` on a `git` built without PCRE2
fails the command (the empty pattern counts every line under any type that works); the trailing `--` ends the revisions,
so that an id is never read as a path. Only a file side is ever named, since a submodule's commit given to it would have
`git` walk its tree. Ids are enough here, unlike for a diff, because a count of stored bytes depends on no attribute.
The patch is a `FileContent`, `text` or `binary` by the same rule as a body, so a patch that is not valid UTF-8 — of a
file in another encoding, or with a header naming a path that is not UTF-8 — is `binary`. A patch over its budget is
refused with `limit_exceeded` (`patch_bytes`), never cut: an incomplete patch is not presented as a diff. A change whose
paths nest — a rename from `foo` to `foo/bar`, or back — cannot keep what lies below the outer path out of a diff
restricted to its paths, so it is read in one of two ways. When both of its sides resolved to an object that is a file
or a symbolic link, in the staged group or a comparison, its patch is the diff `git` computes between the two versions
themselves, each named by revision and path: `git diff --no-ext-diff --no-textconv --no-color --no-relative
--src-prefix=a/ --dst-prefix=b/ <old-rev>:<old-path> <new-rev>:<new-path> --`, where the old revision is the pinned
`HEAD` commit (or the comparison's left commit) and the new one is the index (`:0`, so `:0:<new-path>`) or the
comparison's right commit. For a change that keeps its kind it is one section with the ordinary `index`, `---`, `+++`
and hunk lines, so its collapsed lines can be expanded; identical content is an empty patch, an executable-bit-only
change an `old mode` / `new mode` pair, a binary side one `Binary files … differ` line (so both bodies still come with
the reply), a link renamed to another link an `index … 120000` section, and a type change (a file that became a link)
the two sections `git` always writes for one, a removal and an addition, which the client joins. Nothing below the outer
path is given to `git`, listed or counted against a budget, and the patch is returned as `git` wrote it. Revision and
path are named, never bare object ids, so the repository's attributes (a path marked as not to be diffed, say) stay in
effect; the operands are followed by `--`, so a file in the worktree named like one cannot be taken for a path; and the
diff takes no pathspec, so `GIT_LITERAL_PATHSPECS` stays set. Every other such change keeps the earlier description: a
side that is absent, a submodule side (two of them, named that way, would be resolved to their commits and have `git`
diff the whole trees, content the change never named), and a nesting pair in the unstaged group, which cannot have two
present sides, since the index cannot hold a path as both a file and a directory. Its index lookup is still matched
exactly, and its patch keeps only the sections between its own two paths, made without rename detection: a diff
restricted to the pathspecs sees another set of rename candidates than the whole-repository `git status` that listed the
change, and could pair one of its paths with a third path below the outer one, whose section would be dropped. It shows
as its old path's removal and its new path's addition. What lies below the outer path still counts against the patch
budget there, so such a change with very much below it is refused with `limit_exceeded` rather than read. The index
entries of a nesting pair are looked up once per path, so that nothing below the outer path is listed or counted against
the metadata budget in either route; the two lookups are two reads of the index, and an entry that moved between them is
caught by the comparison of the index before and after the patch that answers `source_changed`. A `change` naming no
side its group can read — both sides absent, an `out_of_scope` side outside the staged group, an untracked change with
an old side — is `invalid_change`.

#### Reading a change's bodies

`read_project_change_bodies` and `read_project_comparison_change_bodies` return the whole old and new bodies a patch was
made from, for a client expanding the lines the patch collapsed. They are sent only when the user expands: the bodies
are not part of a patch reply, which carries a body only where no patch shows the content (a binary change), and not
part of any snapshot.

The request names the change as the patch request does (`change`, and `left` and `right` for a comparison) and adds the
versions the patch reply reported for its sides, `old` and `new`: `{"state":"present","source":…}` with the side's
`source` returned as the reply gave it, or `{"state":"absent"}`. The change is resolved exactly as for its patch — the
same sources, the same rules for a side named absent or added with intent to add, the same recheck of the index and the
file on disk — and the sides found are compared with the versions named before any body is read. A side that differs,
present where absent was named or the reverse, is refused with `source_changed`, and nothing is read: the client reads
the patch again, and so never shows a patch beside bodies of another revision. A body is then read from the very blob
or file version that matched, so the two bodies and the patch come from one state.

The reply carries `old` and `new` as `SideRead` records with the body in `file`, a `FileContent` as in `project_file`,
or `absent` for the side an added or deleted file does not have. The records also carry `lines`, counted from the very
bytes the body carries. A body is read with the file budget: one over 4 MiB is refused with `limit_exceeded`
(`file_bytes`, carrying its `size` when known), never cut, and so is the whole request, since half the bodies cannot
expand anything; the reply as a whole is held to the reservation of a change's diff (see "Browse budgets"). Because the
change is resolved by making its patch first, a change whose patch is itself over the patch budget is refused with
`limit_exceeded` (`patch_bytes`) before any body is read, exactly as its patch request is. A side that is a link or a
submodule has no body and is refused with `unsupported_file_type`. A side read from the worktree whose path has a clean
filter in effect is refused with `clean_filtered`, and so is the request: `git` numbered the patch from the content that
filter produces, the file's own bytes would be lines the patch does not describe, and no `git` command writes a path's
cleaned bytes out for a body to be read from. Both sides are put through that check once the versions the request names
have been compared — so a change already known to have moved on is still `source_changed` — and before either body is
read, so a refusal reads no body at all; a file that moves after the comparison answers `clean_filtered` rather than
`source_changed`, its expansion being one that can never be delivered. A change with no patch to expand — an untracked
file, or one with a side outside the project — is `invalid_change`, refused from the request alone before any side is
read. Reading changes nothing in the repository, takes no lock and refreshes no index, as no browse request does.

#### Comparing two branches

`list_project_branches` lists the repository's local branches — the references below `refs/heads/`, whichever
worktree has one checked out, or none — each with the full object id its reference names, which is the commit at its
tip. A broken branch, whose reference names an object the repository does not have or one that is not a commit, is
listed as it is rather than looked into, since asking `git` what a missing object is would fail the whole list; a
comparison of it is refused with `unknown_branch`, as a branch read is. At most 10,000 branches, or 2 MiB of names as
sent (each branch's name and its upstream's), are listed, the first in byte order; a list cut there carries
`complete: false`.

The branch the main working copy has checked out — the one `git symbolic-ref HEAD` names in the repository's common
directory, whatever format the references are kept in; none when it is detached — carries `upstream`, an
`UpstreamInfo`, when the repository has a remote-tracking branch to compare it with; no other branch carries one. (In a
bare repository `HEAD` names the default branch, which is listed as checked out all the same.) Its `name` is that branch
below `refs/remotes/` as a wire path (such as `origin/main`) and `commit` the object id the reference names, as of the
last fetch — nothing here contacts the remote. It is the remote branch the local one is set to track; when it is set to
track none, or that is not a remote branch (its upstream is another local branch), or the reference it names is gone, it
is the branch of the same name on a configured remote (`refs/remotes/<remote>/<branch>` for a `<remote>` in the
repository's configuration, so `refs/remotes/origin/backup/main` is not `main` unless a remote `origin/backup` exists),
`origin`'s when there is one, otherwise the first remote's in byte order of the names. The lookup asks `git` for those
references by their exact names, whatever the number of remote-tracking references. Besides the listing it runs
`git symbolic-ref` when some branch is checked out in a worktree (none otherwise), then one `git for-each-ref` when the
branch tracks a remote branch and, when that finds nothing, `git remote` and one more `git for-each-ref` for the name on
each remote; the same run asks for the `HEAD` of each remote too (see below). A branch for which all of that finds
nothing leaves the reply with a `default_branch` instead, an `UpstreamInfo` of the same kind: the remote branch the repository's remote default branch points at, which is what
`refs/remotes/<remote>/HEAD` names (as `git clone` or `git remote set-head` leaves it) for a `<remote>` in the
repository's configuration, `origin`'s when there is one, otherwise the first such remote's in byte order of the names,
with the object id that branch is at. Only a `HEAD` that is a symbolic reference to a branch below `refs/remotes/`
that the repository has counts: a remote whose `HEAD` is anything else is passed over for the next one, `origin`'s
included. The reply has none when no remote has such a `HEAD`. The lookup adds no run: it is the same `git remote` and
the same `git for-each-ref` as the same-named branch's, which asks for the `HEAD` of each remote beside it. That is
one to four runs in all, and usually two. A lookup that is past one of its budgets (see "Browse budgets")
gives up with what it has found, which is nothing unless the branch's upstream was found first, and `HEAD` that `git`
cannot answer for is such a failure; the reply says `upstreams_complete: false` (absent otherwise), so that a client does
not take the branch for one that has none.

A branch the daemon can name a responsible session for carries `origin`, a `BranchOriginInfo`: `responsible_session` is
the session working on the branch now (it may be gone), `responsible_title` is the title it had when it became
responsible, and `responsible_since` is when it did, in milliseconds. The session whose own git reported creating the
branch is responsible for it until the record is moved to another; nothing else about who created it is kept. A project
session's agent is started with `core.hooksPath` pointed, through `GIT_CONFIG_PARAMETERS` (after the user's own
entries there; the user's `GIT_CONFIG_COUNT` entries are left as they are), at hook dispatchers of the daemon's, and
when a reference transaction of any git in that agent's process tree commits a branch that did not exist
while the transaction was prepared, the `reference-transaction` dispatcher reports it to `POST /git-ref/:session`
(below) — a forced update of an existing branch is not a creation; every other hook, and that one too, runs the hook the
user's own configuration names. The `reference-transaction` and `pre-push` dispatchers also run the revert gate, after
the user's hook has passed, as `POST /revert-gate/:session` (below) describes. The report is recorded only for a
repository the session's own project is in, and, where the repository keeps reflog files, only while the branch's
reflog still begins with its creation at the reported commit.
The command that made the branch is never read, so any command, alias or script counts alike; a branch no session's git
reported — one made in the user's own terminal, a copy (`git branch -c`), one made while the daemon was not running —
carries no `origin`. A branch renamed after it was recorded keeps its `origin` under the new name, which git's reflog
records. Nothing is injected, and nothing attributed, where the user's `git` is older than 2.36. Listing the branches is
also what removes the record of a branch that no longer exists, and at most 1,000 branches of a repository carry one:
past that, a record is dropped by the time its branch was created, oldest first. The record is kept in the daemon's
database only; nothing is written to the repository.

In a repository whose references are kept in reftable format there are no reflog files, so a record is taken at the
reported commit and time and cannot be held against its branch's birth: a branch deleted and made again under the same
name between two listings keeps the first one's `origin` until the name itself goes, and a rename is not followed. That
is the one place a record can outlive the branch it was made for by more than a second. The same holds anywhere for a
branch deleted and made again at the same commit within the same second, whose first reflog entry is then identical. Nor
does a record outlast its reflog: `git gc` drops reflog entries older than `gc.reflogExpire` (90 days by default), and a
branch whose first entry has gone loses its `origin` for good.

`compare_project_branches` compares the right branch's tip, as the new side, with the commit the two branches forked
at, as the old side — their merge base, as `git diff left...right` takes it — so it lists what the right branch has
changed since, and whatever only the left branch has done is not in it. Swapping the two compares the other branch's
changes. Each branch is checked and resolved to its commit as a branch read is (see "Reading": `invalid_branch_name`,
`unknown_branch`), and the reply reports both — `left: { branch, commit }`, `right: { branch, commit }` — and the merge
base's full id as `base`. Where there are several best common ancestors, the one `git merge-base` prints is used. Two
branches with no commit in common have no merge base, and are refused with `no_merge_base` (`no_merge_base_shallow` in a
shallow clone) rather than compared tip to tip, which would present the whole of one branch as a change of the other.
Every change in the reply is between `base` and the right commit, in the `committed` group, its present sides' `source`
naming the commit and the blob (with no `branch`, which the endpoints carry). Two branches at the same commit have no
changes, and the reply says so by its two equal commits and a `base` equal to them; a right branch that is an ancestor
of the left one forks at its own tip and has none either.

Only the left side can be something other than a local branch. With `left_remote` it is a remote-tracking branch,
checked and looked up as exactly `refs/remotes/<left>` in the same way, and the reply's `left` carries `remote: true`; a
local branch of the same name is not the one compared. With `left_empty` it is the empty tree: `left` is ignored, the
reply's `left` is `{ branch: "", commit, empty: true }` with `commit` the empty tree's id in the repository's object
format, `base` is that id too, and no merge base is looked for, so every file of the right branch's tip is an addition.
A read of one of the comparison's changes names the endpoints back as the reply reported them; an endpoint's `remote`
makes its name checked as a remote-tracking one, and `empty` requires `base` to be the empty tree's id (`invalid_commit`
otherwise). A `right` that says `remote` or `empty` is refused with `invalid_branch_name`.

The listing compares the two commits' whole trees, with rename detection on, so a rename into or out of the project's
scope is found against the rest of the repository; an entry is kept when either side is inside the scope, and a side
outside it is `out_of_scope` with its `repository_path`, as in a worktree's listing. When the whole trees' comparison is
past its 8 MiB budget (far-apart branches of a large repository) and the project is below the repository's root, its
own directory is compared instead: a rename across the scope's boundary then reads as the addition or the deletion it
is inside, the way a rename on disk does in a worktree's listing, and nothing outside is named. A type change is one
change whose sides have different kinds; a submodule is a change only when the commits record it at different commits.
Nothing is read from any worktree's disk or index, so the project's folder does not have to hold a path for a
comparison to list or read it, and a comparison means the same whichever worktree is chosen for the uncommitted
changes. A list over its budget is cut and carries `complete: false`, as a change list is: at most 10,000 entries or
2 MiB of paths as sent.

`read_project_comparison_change` names the comparison it belongs to by both endpoints and its `base`, as the
comparison's reply gave them, and the daemon reads from `base` and the right commit only: each `commit` and `base` must
be the full id of a commit in the repository (`invalid_commit`, `unknown_commit`) and each `branch` a branch name
(`invalid_branch_name`), but the branches are not
looked up again. A branch moved or deleted since its comparison was listed therefore never repoints the comparison; it
reads as it was until the comparison is asked for again, which resolves the branches' new tips, or is refused with
`unknown_branch` for a branch that is gone. A commit the repository no longer has — a deleted branch's, once pruned — is
`unknown_commit`, and an object missing from the repository fails the read with `git_failed`; nothing is read in its
place. Otherwise the change is read as a staged one is, its old side from `base` and its new side from the
right commit: a side named absent is looked up at the other side's path, a side outside the scope gets no body and the
change no patch, the patch is made between the two commits over exactly the change's paths (paths that nest read as
"Changes and comparisons" describes), a side's `file` is carried where no patch shows its content, a file side carries
its `lines` by the rule "Changes and comparisons" gives (a commit's blob is counted like an index's), and both sides
absent is `invalid_change`. Since a commit's content never changes, nothing is looked at again once the patch is made,
and the reply never mixes versions. The daemon does not check that the change a read names is one the comparison listed:
like a `read_project_file` of a commit, a read is held only to the project's scope and the two commits it names.

#### The commits of a branch

`list_project_commits` lists, one by one, the commits a comparison's right branch has made since the fork: those
reachable from `tip` and not from `base`, as `git log base..tip` gives them, newest first in its order. Each of `base`
and `tip` must be the full id of a commit in the repository (`invalid_commit`, `unknown_commit`); no branch is looked
up, so like a comparison's changes, a commit list never moves with a branch. A `tip` equal to `base` has no commits. A
`base` that is the empty tree's id (what a comparison from the empty tree reports) is accepted in place of a commit, and
lists every commit reachable from `tip`, the root commits included; the commit budget applies as ever.
Each `CommitChanges` names the commit, its first parent (`null` for a commit with no parent: the first commit of a
history, which a branch has when it is listed from the empty tree or has merged in an unrelated history), its subject
line — read as UTF-8 with replacement characters and cut to 200 characters — and its changes against that parent that
touch the project, in the `committed` group, its present sides' `source` naming the parent's or the commit's blob. A
merge commit's changes are those against its first parent, what it took in; a commit with no parent is compared with the
empty tree. A commit that changed nothing in the project is listed with no changes. The changes are found as a
comparison's are (see "Comparing two branches" above): the whole trees are compared with rename detection on, a side
outside the scope is `out_of_scope`, and when that output is past its 8 MiB budget, a project below the repository's
root is listed within its own directory instead — and then only the commits that touch it are listed — while a project
at the root is refused (`git_output`). At most 100 commits are listed, the newest, and `commits_complete` is false when
there were more; their changes together are held to one change list's budgets, at most 10,000 entries or 2 MiB of paths,
and past that the last commit listed holds only the changes read before the budget ran out, the older commits are left
out (as is the commit the budget ran out in when none of its changes fit, so no commit is listed as having changed
nothing that did), and `complete` is false. Nothing is read from any worktree's disk or index.

`read_project_commit_change` and `read_project_commit_change_bodies` read one change of a commit as
`read_project_comparison_change` and its bodies read one of a comparison, with `parent` (or the empty tree, for none) in
place of `base` and `commit` in place of the right commit: each of `commit` and `parent` must be the full id of a
commit in the repository, but whether `parent` is the commit's own parent is not asked, a read being held only to the
project's scope and the commits it names.

#### Git invocation

Every `git` a browse request runs gets the daemon's shared git environment ("Git environment" above), and on top of it:

- `GIT_LITERAL_PATHSPECS=1`, so a file name is never a pattern — except where a file's path is given to `git`: a read
  from the index or a commit names the path with `:(top,literal)<path>`, and a change's index lookups and its diff
  match each path exactly and nothing below it with `:(top,literal)<path>` and `:(top,exclude,glob)<path>/**` (the
  path's glob characters escaped) (see "Changes and comparisons" for a change whose paths nest), and so run without
  it. `top` takes the path from the worktree's root as given: `git` otherwise checks a path for an absolute one, and
  on Windows a name such as `a:b` is one, a drive, which would fail the read as outside the repository. A path
  operand, which reads no pathspec magic (the attribute lookup a change read makes), is given as `./<path>` for the
  same reason. The diff between two versions of a nesting pair, and the line count of a change's blobs, take no
  pathspec at all and keep the setting;
  `GIT_NO_REPLACE_OBJECTS=1`, so an object id names the object stored under it; `GIT_NO_LAZY_FETCH=1`, so a partial
  clone's missing object fails the read instead of going to the network; `GIT_OPTIONAL_LOCKS=0`, so `git status` never
  takes the index lock to write back what it refreshed; and discovery capped at the home directory as above.
- Every command runs with `--no-pager -c core.fsmonitor=false -c diff.autoRefreshIndex=false`, and every diff-family
  command with `--no-ext-diff --no-textconv --no-color`: a configured external diff, textconv filter or file-system
  monitor is a program that would run during the read and, for the first two, rewrite what is returned; and `git diff`,
  comparing the index with the disk, would otherwise take the index lock and rewrite the index for a file whose
  timestamps moved but whose content did not, which `GIT_OPTIONAL_LOCKS` does not prevent. No browse request writes to
  the repository. Clean and smudge filters stay in effect, since they define what a file's content in the repository is.
- Output is read as bytes, bounded while it is read, under a deadline, and the whole process group is killed on a
  deadline, an output budget or a cancel. A `git` whose output is still held open by something it started after it
  has exited fails rather than handing back output that may stop short.

This needs Git 2.36 or later, for `git worktree list -z`. `GIT_NO_LAZY_FETCH` came with Git 2.45; an older Git ignores
it, and can still fetch a partial clone's missing object during a read. Telling a branch not born yet from a broken one,
for a staged change's `HEAD`, takes `git show-ref --exists` (Git 2.43); before it, a broken branch is taken for one not
born yet, and its staged changes are compared with the empty tree.

#### Reading a reply in parts

A frame is written whole or not at all, and a client whose socket takes none of a frame's bytes for 30 seconds is
disconnected (see "Transport"); a file body, a patch or a change list at the top of its budget is several megabytes as
sent, which a mobile link can take longer than that to carry. A browse request may therefore carry `part_bytes`, the
most bytes the client wants one reply frame to carry. It is cut to 1 MiB and raised to 16 KiB, and ignored by
`search_project_content`, `read_file_range` (already a part) and `read_reply_part`.

The request is served as ever. A reply whose serialized form is at most `part_bytes` is sent as it is, so a client
handles either kind of reply to such a request. A larger one is held by the daemon, and the request is answered with a
`reply_part` carrying its first part: `reply`, the handle of the held reply, `total`, its length in bytes, `offset` and
`data`, the base64 of at most `part_bytes` of its bytes from `offset` (fewer at the end, or where the room the reply
keeps for a part is smaller; an `offset` past the end is answered as `total`, with no data). The client asks for each
further part with `read_reply_part` (`reply`, `offset`, and `length`, defaulting to `part_bytes`), the next `offset`
being the last one plus the length of its decoded `data`, and has the whole reply once the parts reach `total`: joined
in order and read as UTF-8, they are the reply exactly as it would have been sent in one frame, the asking request's
`id` included. Parts asked for one after another without waiting are served in the order they were asked for, one at
a time. A frame is thus about four thirds of a part and a small envelope, so a client
picks the part size from what its link carries well within the write limit: 256 KiB parts, about 350 KB a frame, take
some 11 seconds at 256 kbit/s.

The held reply is the one read the request made, under that read's own checks (a file that changes while it is read is
`source_changed`; a blob or a commit names its content), so its parts can never be stitched from two states of what was
read. A change made after the read shows in the next read's `version`, `blob` or `commit`, as for any reply.

A held reply keeps what its request held: its reservation, shrunk to its serialized text and room for one part's
frame, and its place among the connection's outstanding requests. The per-connection and daemon-wide budgets therefore
hold as they do for replies waiting to be written, and its parts are written from that room, one at a time, on the
browse reply queue behind control events: a `read_reply_part` asked while another part of the same reply is still being
written waits for it. It belongs to its request's slot, and is released:

- once the part reaching `total` is sent, so a client that gives a read up asks for a part at `total`, or sends a newer
  request in the slot;
- when a newer browse request takes its slot; a `read_reply_part` waiting then, or asked afterwards, is answered
  `request_superseded`;
- 60 seconds after its latest part was written with no further part asked for, and when the connection closes; a
  `read_reply_part` for it afterwards is answered `reply_part_unavailable`, and the client asks for the whole read
  again.

A daemon that predates `part_bytes` ignores it and answers whole, as the protocol has a daemon do with a field it does
not know.

#### Browse budgets

| Budget | Value | Why |
|---|---|---|
| File body | 4 MiB | Of the tracked files measured across seven real projects (about 3,000 files), 99.9 % were under 2.4 MB; the largest text file was a 2.3 MB string catalog and the largest image 2.6 MB. Only one file was larger than this budget, a 13 MB `.wasm` — not something anyone opens in a viewer |
| File range part | 1 MiB | A part travels base64-encoded in one frame (about 1.4 MB) among the connection's events, which wait behind it, so it is kept small; a copy is as fast as one part per round trip allows. Reserves about 3.1 MiB (the part as read, base64-encoded and serialized, and room for the frame) |
| Reply part | 1 MiB, at least 16 KiB | What one `reply_part` carries before base64, as a file range part and for the same reason; the floor keeps a reply from being read in a flood of tiny requests. A held reply keeps room for one part's frame, about 1.4 MiB, beside its text |
| Held reply idle | 60 s | How long a reply held for parts is kept after its latest part was written with no further part asked for: a part takes at most the 30 s write limit to write, and the client asks for the next at once |
| Patch, per change | 4 MiB | 99 % of the measured commits' whole patches were under about 1.2 MB, so one file's patch under this is the overwhelming case |
| Directory entries | 10,000 | Counted on disk across the same projects' worktrees, ignored directories included: the largest held 6,418 entries (a Gradle cache) and 4,536 (an icon package in `node_modules`); 99.99 % held under 1,600 |
| Listing names | 2 MiB, as sent | Bounds a listing whose names are few but long, counted as JSON writes them; 10,000 names of typical length are a small fraction of it |
| Search entries visited | 250,000 | Counts matching and nonmatching entries across the traversal |
| Search matches | 2,000 | Bounds a recursive result list before it is cut short |
| Search paths | 2 MiB, as sent | Bounds escaped path bytes in a recursive result |
| Search directory depth | 128 open directory levels | Bounds descriptors and traversal stack; deeper subtrees are skipped and the search marked incomplete |
| Search elapsed time | 5 s, checked between entries | Bounds traversal work while allowing the current filesystem operation to finish |
| Content search time | 10 s | VS Code's default. Measured here, a search of this repository (about 3,300 files, 57 MiB, its ignored folders left out) takes about 0.15 s, and one of its `node_modules` (about 110,000 files, 1.1 GB) 3.2 s from a cold cache and 2.1 s from a warm one, on an external SSD |
| Content search matches | 20,000 | VS Code's default |
| Content search file size | 50 MiB | VS Code's default; a larger file is skipped, not searched in part |
| Content search bytes read | 2 GiB | Reading contents costs far more than reading names: room for the measured `node_modules` (1.1 GB) or a Linux kernel checkout (about 1.2 GB) in one search, while a search including ignored build output of tens of GB stops in a few seconds rather than reading the disk for the whole 10 s |
| Content search events | 8 MiB, as sent | 20,000 matches measured at 1.0–2.6 MB as sent (lines of this repository and of its `node_modules`), so this holds them with room for longer lines. It is the search's whole reservation: each batch is carved out of it and gives its share back once written |
| Content search line | 250 characters, 40 before the first match | VS Code's preview length; the text of a longer line is clipped around its first match |
| Content search line read | 2 MiB | The most each walk thread's line buffer grows to; a file with a longer line cannot be searched and the search is incomplete. Not reserved: a search runs about one walk thread per core, so its buffers can come to that many times this beside its reservation |
| Content search work in flight | 16 files' matches | What the walk threads hand over ahead of the batches. The walk threads count each matching line as they collect it. Once more matches are collected than the search reports, a file holding counted lines stops at its next matching line and hands what it holds over, and a thread holding none waits until the batches reach the bound or a file that turns out binary has its lines taken back off; so the lines held before they are sent stay within about the match bound and one line per walk thread (each at most 250 characters and its path). A file stopped at the bound is read to its end for a NUL, so that a binary one is still dropped. Not reserved: they are serialized into the batches, which are |
| Ignored check, per listing | 5 s | The `git check-ignore` runs behind a listing, all together: which entries are ignored is an addition to a listing already read, and a folder in view is relisted every few seconds. Past it nothing is marked |
| Ignored folders remembered | 32 folders, 30 s | A folder's ignored entries are reused while its names and the files that decide them are unchanged; the least recently stored goes first |
| Ignored paths, per search | 2 s, 4 MiB, 100,000 paths | The `git ls-files` runs of one search together, counted inside the search's 5 s. A run past any of them is dropped and the search goes on without those exclusions |
| Change entries | 10,000 | The largest measured commit changed 704 files and 99 % changed under 170; a worktree's pending changes are smaller still. A change list past it is cut |
| Change paths | 2 MiB, as sent | Bounds a change list whose entries are few but whose paths are long, counted as JSON writes them, the repository paths of sides outside the project included. A change list past it is cut |
| Untracked files counted, per change list | 32 MiB | The bytes of untracked files a change list reads to count their lines, together; a file over the file body budget is never counted. Reached only by something like an untracked dependency directory nobody ignored, where reading every file would be the listing's slowest part. The files past it are listed without a count |
| Line counts output, per listing | 2 MiB | The `git diff --numstat` or `git log --numstat` behind a listing's `stats`, sized for what a listing carries: two counts and a path (two for a rename) a record, within the path budget. A run that prints more, as one beside a cut listing can, leaves the listing without counts |
| Line counts deadline | 5 s | The counts are an addition to a listing already read, so a slow run is dropped quickly rather than waiting out the `git` deadline; the listing goes without counts |
| Branches | 10,000 | A repository usually has a handful to tens of local branches, and one kept for years with every branch left behind a few thousand. A branch list past it is cut |
| Branch names | 2 MiB, as sent | Bounds a branch list whose branches are few but whose names are long, counted as JSON writes them, the name of an upstream with its branch's. A branch list past it is cut |
| Branch origins, per repository | 1,000 | Which session is working on a branch, kept in the daemon's database (see "Comparing two branches"). In a repository with more branches than this the ones a listing reaches first keep theirs and the rest carry none; a record past the cap is dropped oldest first, by the time its branch was created. A branch list reserves 768 bytes for each one it attaches, as JSON writes it |
| Origin title | 80 characters | The responsible session's title as the record snapshots it when the session becomes responsible, so the badge can name it once it is gone; a longer title is cut to this |
| `git for-each-ref` output for a branch list | 3.5 MiB | One branch past the budget is asked for, each a line of about 90 bytes beside its name, so this is room for names averaging some 270 bytes. Past it the branch list is refused (`git_output`) |
| Upstream lookup, reference names | 64 KiB (24 KiB on Windows) | The exact names one `git for-each-ref` is asked for: the main working copy's branch and the `HEAD` of each remote, so room for some one thousand remotes (some four hundred on Windows, whose command line holds less). Past it the lookup is not made, and the list says `upstreams_complete: false` |
| Upstream lookup, `git remote` output | 32 KiB | The names of the repository's remotes. Past it neither the same-named branch nor the default branch is looked up, and the list says so |
| Upstream lookup, `git for-each-ref` output | 128 KiB | A line for each name asked for that exists, and for whatever lies below one (`refs/remotes/origin/a/b` below `refs/remotes/origin/a`). Past it the list says so |
| Commits, per commit list | 100 | A branch under review holds a handful to a few tens of commits since it forked; each one listed is a section of a client's change list, so past this a list stops being a way to read a branch commit by commit. The newest are listed |
| Commit subject | 200 characters | A subject is the commit message's first paragraph joined into one line, which nothing bounds; a longer one is cut to this |
| `git log` output for a commit list | 8 MiB | As a comparison's `git diff-tree`, and for the same reason; past it a project below the repository's root is listed within its own directory, and a project at the root is refused (`git_output`). That second run can double a commit list's worst-case time: two runs of up to the 30 s `git` deadline each |
| `git diff-tree` output for a comparison | 8 MiB | As a change list's `git status`, it covers the whole tree, so a rename into the project is found against the rest of the repository; a record is about 100 bytes and its paths. Past it a project below the repository's root is compared within its own directory instead (see "Comparing two branches"), and a project at the root is refused (`git_output`), as is a directory's own comparison past it. That second run can double a comparison's worst-case time: two runs of up to the 30 s `git` deadline each |
| `git status` output for a change list | 8 MiB | The status covers the whole worktree, since a rename into the project is only found against the rest of the repository; a record is about 120 bytes and its path, so this holds tens of thousands of changes. Past it the change list is refused (`git_output`) rather than built from part of the output |
| `git` metadata output | 1 MiB | A `worktree list` entry is about 200 bytes; one path's index or tree entry is one line; a change's line counts are one line per object |
| `git` stderr kept | 64 KiB | A `git` message is a few hundred bytes; the rest of a longer one is read and dropped |
| `git` deadline | 30 s | Browse reads are local, so this only catches a wedged repository (a dead network volume, a held lock) |
| Reads at once, daemon-wide | 4 | A viewer, its neighbour and a couple of directory expansions in parallel; more waits its turn. A read from disk has no deadline, so a volume that stops answering can hold these. A content search holds one while it runs (its 10 s, unless a filesystem operation stalls), and gives it back while a batch waits for room on the reply queue |
| Outstanding requests, per connection | 16 | Waiting, being read, or queued until their reply is written. One more is refused with `limit_exceeded` at once, so a flooding client cannot grow the daemon's backlog |
| Reserved per request | about 12 MiB for a file or a project source, about 7.8 MiB for a listing, about 21.9 MiB for a search, 8 MiB and 4 KiB for a content search (what it sends, see "Searching file contents"), about 11.8 MiB for a branch list, about 35 MiB for a change list or a comparison, about 35.3 MiB for a commit list, about 24.3 MiB for a change of either, or for the bodies of one | Each request reserves its worst case before it starts. For a file that is three times the file body (a text body held as read and serialized, JSON escaping at most doubling it; a binary body held base64-encoded and serialized again) and room for the rest of the frame; for a listing, its names and the rest of its entries, each held as read and serialized, and for a search the same with its ignored paths (the `git ls-files` output while it is read and the paths as a set holds them, at 64 bytes each beside their bytes); for a branch list, the `git for-each-ref` output while it is read, its branches at 128 bytes each beside their names and the origins attached to at most 1,000 of them at 768 bytes each, held as built and serialized, and the upstream lookup's names and output; for a change list, the `git status` output while it is read and its entries, at 768 bytes each beside their paths, held as built and serialized, and for a comparison the same with its `git diff-tree` output, and for a commit list the same with its `git log` output and its commits at 1,536 bytes each beside their changes, each with the line counts' output (2 MiB) and the paths and records they are matched with, at 128 bytes each beside their paths; for a change of either kind, two bodies as a file reserves them beside a patch of at most 64 KiB, a body coming with a patch only when the patch carries no content (a text patch alone, at most 4 MiB, needs no more than one body). The reservation shrinks to the serialized reply and is given back once the reply is written to the socket. A reply that would be larger than its reservation is refused (`reply_bytes`) |
| Bytes held for replies, per connection | about 48 MiB | Four file reads at their worst, so one window gets every read the daemon runs at a time |
| Bytes held for replies, MCP tools together | about 48 MiB | The `list_project_changes` and `read_project_diff` reads of every session share one connection's share, taken before the daemon-wide bytes and a read slot, so a few agents' reads cannot hold the budget a window's reads need; a read keeps its place until the agent's answer is built, and gives it back as soon as its `git` stops if the call is dropped |
| Bytes held for replies, daemon-wide | about 96 MiB | Twice one connection's share, so a client that stops reading cannot hold every other connection's reads up |
| Writing one frame | 30 s | Any frame on the control socket, not only a browse reply. On a loopback connection a client that takes no bytes for this long has stopped reading; its connection is closed, giving back what its queued replies held, and it reconnects to a fresh `snapshot` and asks again |

A request takes its reservation in the order it came, out of the connection's share and then the daemon's: a large one
waiting for room — a change list or a change at its worst, beside reads already holding theirs — holds back the smaller
ones that came after it until it starts. A window reading a change holds two of these at once where it expands one: the
patch and the bodies are separate requests, and two reservations of a change's class are more than a connection's share,
so the later one waits for the earlier to give its reservation back, and whatever was queued behind it waits too.

#### Transport

Browse replies leave on a queue of their own, and a connection's writer sends a control event (a broadcast, the reply
to any other request, any `error`) before a browse reply waiting at the same moment, so a burst of file bodies delays a
status change by at most the one frame being written. Every failure of a browse request is an `error` on the control
queue, carrying the request's `id`. A request refused for being past the outstanding bound waits for room on that
queue before the next frame of the connection is read, so a client flooding the socket without reading it is slowed
down rather than buffered for. A failure, like a reply, keeps its place among the connection's outstanding requests
until it is on the queue.

A client whose socket accepts none of a frame's bytes for 30 seconds is disconnected, whether or not it asked for
anything: a client that stopped reading would otherwise hold every frame queued for it, and the reply bytes those hold,
for as long as its socket stays open. A client that is only slow loses nothing it cannot get back — it reconnects, and the `snapshot` it
is sent then carries the current state.

A browse request may carry a `slot`, any string the client picks; slots belong to one connection. A newer browse
request in the same slot cancels the older one still outstanding — its file read stops, its `git` is killed — and the
older one is answered `request_superseded` — unless it is a content search already acknowledged, which stops and sends
nothing more (see "Searching file contents"). A client gives one slot to each thing that shows one result at a time (the
file a viewer shows, say) and none to requests that should all complete. Closing the connection cancels whatever it
had outstanding.

A browse request may also carry `asked_by_person: true` (absent means false) when a person has just asked for its reply
— opened a menu that lists it, pressed Try again or Refresh — rather than the client asking again while the reply is
on screen. The user's `git` is then looked for once more in a fresh snapshot of their shell where the cached one finds
none (see "Git environment"), at the cost of starting their login shell; a request a client repeats on a timer leaves
it out, so that a missing `git` does not start a login shell on every round.

## `GET /ws/term/:session` — terminal stream

`:session` is a session's id or a shell terminal's. A shell terminal is attached to with the same frames as a
session, and its screen is never frozen; what is said below of the preview of a session without a process is a
session's alone.

- Daemon to client: **binary** frames carrying raw PTY output. Attaching to a live process, the first frame is the
  **first paint**: the daemon's parsed copy of the terminal serialised as escape sequences, then live output follows.
  The paint resets the client's terminal (`ESC c`) and clears it, then writes up to `history` rows of the normal
  screen's scrollback (the attach request's query parameter, `/ws/term/:session?history=N`; absent means none, and a
  value that is not a whole number refuses the upgrade with `400`; the daemon keeps at most 10,000 rows), which
  scroll into the client's scrollback, then the screen's rows, entering the alternate screen first when the program is
  on it, and then the scroll region, the saved and current cursor with the attributes it draws with, the modes
  (insert, newline, origin, mouse reporting, focus reporting, bracketed paste, application cursor and keypad, a hidden
  cursor, disabled line wrap), the cursor style a program chose and the window title. Rows are written one after
  another with their soft wraps, so a client of the terminal's width reflows them as the program's own output. It is
  produced at the point live output is appended, so no byte is lost or repeated between the paint and live output, and
  it is the same however much the program has written. Not painted: the normal screen behind the alternate one (a
  client that attached while the program was on the alternate screen shows a blank normal screen once the program
  leaves it), character sets, tab stops, colour palette changes, kitty keyboard flags, and in origin mode a saved
  cursor outside the scroll region, which lands on the region's edge.
- Attaching to a live process, the daemon first sends one **text** frame, before the paint:
  `{"type":"replay","length":N,"offset":E,"answered":K}`. `length` is the paint's size in bytes, which is never 0.
  `offset` is the count of bytes of output the daemon had handed to clients when the paint was taken (the process's
  output without the queries the daemon answered, below), so the end of every later output frame is `offset` plus the
  bytes received since. `answered` is how many of the
  paint's leading bytes hold only settled output (see "Answers to the queries passed through" below), whose queries the
  client does not answer: all of them, since the paint asks nothing. The same mark comes before each fresh paint the
  flow control below sends in place of a backlog, and the client counts the output on from its `offset`. A saved,
  frozen or no-process preview and an exited shell's paint get no mark.
- Right after each mark, before its paint, the daemon sends the terminal's **size**:
  `{"type":"size","cols":N,"rows":N,"held":B}`, so the client takes that size before it writes the paint. It sends the
  same frame again whenever the size changes, or whether a client holds it does, placed at that point in the output, so
  the output after it is laid out for the new size (a repaint the daemon has the program make, by resizing it one row
  and back, shows as two). `held` is whether any attached client has asked for a size (`resize`) and not withdrawn it
  (`watch`); while none has, the terminal keeps the size it has, and a client that asks for one takes it over. Like the
  mark, the frame does not count against the flow control's credit. A daemon that sends no `size` before the paint
  predates it.
- Client to daemon: **binary** frames are raw PTY input, written through verbatim. **Text** frames are JSON control:
  `{"type":"resize","cols":N,"rows":N}`, `{"type":"reply","data":"…","offset":O}` and
  `{"type":"display","foreground":"#rrggbb","background":"#rrggbb","cursor":"#rrggbb","cell_width":W,"cell_height":H}`
  (both below), `{"type":"ack","bytes":N}` (flow control, below), `{"type":"activate"}` ("Display.", below) and
  `{"type":"watch"}` (below).
  Supported dimensions are 2–1,000 columns and 1–500 rows; other sizes are ignored and logged. A `resize` asks for a
  size rather than setting it: the terminal has the size the most recently active client that has asked for one (see
  "Display." below for what makes a client active) last asked for. A client's latest size is kept, and applied, without
  the client sending it again, whenever that client becomes the most recently active one; when it leaves, the next one's
  applies, and with no client attached the terminal keeps its size. Control frames are read only once the paint has been
  sent, so a resize a client sends as it connects is applied after its paint (attaching makes it the most recently
  active client), and the program redraws for the new size over the screen the client already shows. Input, replies and
  resizing are refused once the session's preview has been frozen. While a session's messages are held (during a
  handoff, an agent's transfer of a session it owns, or a change of its account's sharing), its input waits unwritten in
  the connection: it goes in once the hold ends with the session still running, and when the socket ends first (the
  session archived or restarted) it is reported as `terminal_input_lost`.
- **Watching.** A client that has not asked for a size only watches: its attach, its input and its `activate` change
  nothing about the size, its input still reaches the program, and it shows the terminal at the size the `size` frames
  tell it. A watcher sends no `display` either, since a display it reported would answer the program's queries and
  could have the program redraw for every client. To take the terminal over, a client sends `resize`, `display` and
  `activate` (a `resize` alone is applied only while the client is the most recently active one; its attach's
  precedence may have lapsed); from then on its size counts as any client's does. `{"type":"watch"}` takes it back to
  watching: its size and display no longer count, those of the most recently active client that has one apply in
  their place, and with no client asking for a size the terminal keeps the one it has. A daemon of the same generation
  that predates watching ignores `watch` and sends no `size`.
- **Answers to the program's queries.** A program asks its terminal things through its output — the cursor position
  (`CSI 6n`), a colour (`OSC 11 ?`), the device attributes — and reads the answer as input. The daemon answers these
  itself from its parsed copy of the terminal, the moment it reads them, whether any client is attached or not, and
  leaves them out of the output it sends, so no client sees them: the primary and secondary device attributes
  (`CSI c`, `CSI > c`), the status and cursor position reports (`CSI 5n`, `CSI 6n`), the state of the modes clients
  keep as the daemon does (`CSI ? Ps $ p` for application cursor keys, origin, auto-wrap, cursor visibility, mouse
  reporting 1000, 1002, 1003 and 1006, focus reporting, the alternate screen, bracketed paste, and colour scheme
  updates (2031, below); `CSI Ps $ p` for insert and newline), the text area in characters and pixels and a cell in pixels (`CSI 18t`,
  `CSI 14t`, `CSI 16t`), the foreground, background and cursor colours (`OSC 10 ?`, `OSC 11 ?`, `OSC 12 ?`, a colour
  the program set itself read back as set), and whether the colour scheme is dark or light (`CSI ? 996 n`, answered
  `CSI ? 997 ; 1 n` for dark and `2 n` for light). Where the host answers the device attributes, status and cursor
  position reports itself (the system's console host on Windows), the daemon leaves those to the clients. A query cut
  across two reads of the output is held back until its end arrives. While the daemon is not linked to the process
  holder that runs the terminal, the holder answers the primary device attributes itself, with the same answer, and
  nothing else (see "Terminal queries while no daemon is connected" in `docs/product/process-holders.md`); a query in
  the output a holder kept, which the daemon is handed when it links, is never answered, except in the output written
  since a planned stop handed the terminal over, where one at most about a second old is answered unless it is of a
  kind the holder answered itself (see `POST /planned-stop`).
- **Display.** Colours and sizes are answered from the display of the most recently active client that has reported one:
  a client is active when it attaches, whenever it sends input other than its terminal's own reports (focus, pointer
  motion, wheel and the like), and whenever it sends `{"type":"activate"}`, which a client sends when the person turns
  to its terminal (selects it, clicks it, comes back to its window while it is shown, or resizes the window they work
  in), and not for a reconnect in the background or a size change in a window in the background. Attaching is passive
  and takes precedence for 30 seconds only, a default rather than a measured idle time: past that, an attach with no use
  since loses its precedence to every client that has been used, and while no client has been used, the one that
  attached last is the most recently active. Input and `activate` never lapse. The terminal's size (`resize` above)
  follows the same ranking, among the clients that have asked for a size, as the display does among those that have
  reported one, and the two are brought up to date together. A client reports its display with a `display` frame on
  attaching and whenever it changes: its foreground, background and cursor colours as `#rrggbb`, and a cell's width and
  height in whole pixels where it knows them (`cell_width` and `cell_height`, both or neither; absent means unknown).
  While none of a terminal's clients has reported one (before the first does, and once every client that had has left),
  the colours are those of the more recent of two: the web client's theme for the `terminal_appearance` the terminal was
  launched for (`open_session`, `resume_session`, `set_session_model`, `switch_session_account` and `handoff_session`
  carry it), or the colours of the display last reported by any client of any terminal of the daemon. With neither (a
  terminal launched without an appearance, such as one an agent opens or one a restarted daemon took over, before any
  client has reported), they are the web client's dark theme. The web client's themes are `#e4e4e6` on `#1e1f22` (dark)
  and `#383a42` on `#fafafa` (light), cursor `#808080` in both. The cell is 8 by 17 pixels, which is also the cell of a
  client that knows none; no client's cell size is taken over by another terminal. A terminal takes that fallback when
  it starts and again whenever its display is next brought up to date (a client activating, reporting, asking for a
  size, its attach's precedence lapsing, or leaving); a report made on another terminal is not pushed to it. A frame
  whose colours are not `#rrggbb` is ignored. A program that set private mode 2031 is told `CSI ? 997 ; 1 n` (dark) or
  `2 n` (light) when the colours answered change, by a report, by another client becoming the most recently active one,
  by the last reporting client leaving, or by a newer daemon-wide report picked up at one of the moments above.
- **Answers to the queries passed through.** Every other query reaches every attached client, whose terminal answers
  it, so the client sends its terminal's answers, as opposed to the user's input, as `reply` frames: `data` is the
  answer, `offset` the end of the output frame whose parsing produced it. Of the answers to a point in the output, the
  first client's are written (that client may send several for the same point); another client's copies are dropped,
  and so is an answer to a point before the last one answered, however late it comes, one to output older than 5
  seconds (a program waits that long for an answer at most, and one that has given up would read it as input), and one
  to a point past the output. Output older than 5 seconds or up to the last point answered is settled. A client sends
  no answers without the mark, for its paint, or for output of an earlier connection. Limits: a query passed through
  while no client is attached is not answered by a client that attaches later, and a client's answer to a query
  passed through reaches the program after the daemon's answer to a query that followed it. Focus reports (`CSI I`, `CSI O`) are
  each client's own and go as input.
- A newly opened `starting` session has no process or saved preview yet, so attaching closes the socket straight
  away. A client waits for the session to leave `starting` (its `session_upserted`) before attaching. During a model
  change, `starting` also covers a controlled stop and the relaunched process's initial observation period:
  attaching returns the frozen preview while the old process stops, or a first paint once the new process is registered.
- Attaching to a session without a process sends its saved terminal preview as one binary frame, when kept, and then
  closes the socket; with nothing kept it closes straight away. A session frozen for archiving or another controlled
  stop already answers this way while its process is still exiting. These connections accept no input. The UI reloads
  the preview on losing its process and displays it read-only while offering resume or reopen.
- The daemon continuously parses terminal output, the source of every first paint. Before a controlled stop
  (archiving, switching accounts or daemon shutdown), it freezes the active buffer, including up to 10,000 rows of
  scrollback when the normal buffer is active, before exposing the no-process status or sending the exit signal. The
  alternate buffer has no scrollback. Shutdown rendering cannot replace that snapshot. An agent exiting or crashing
  on its own instead leaves its final parsed screen.
- A snapshot is ordinary scrolling terminal text with ANSI cell colours and styles, without alternate-screen or input
  reporting modes. It is independent of the live ring's 2 MiB byte window and can wrap to the reader's width. Normal
  buffer content reflows when the live terminal is resized. A preview does not reconstruct the agent's full
  conversation or content already overwritten within its alternate screen.
- Each end replaces the previous preview; starting a new process removes it, and deleting the session deletes it.
  Older saved files containing raw PTY output remain replayable as-is. A session whose process ended before previews
  were kept, or with the daemon killed outright, has none, even if an earlier process left some.
- A shell terminal whose shell has exited answers an attach with a paint of its last screen, as a live attach is
  painted (with the `history` asked for, and without the mark), and then closes the socket, accepting no input. A
  client attached when the shell exits, or when the terminal is closed, has the socket closed once the output waiting
  for it has been sent, whatever its credit (below).
- **Flow control.** The daemon sends a client at most 512 KiB of binary frames, the first paint included, beyond what
  the client has acknowledged; a frame is sent whole once any credit is left, so a client may hold up to one frame more.
  A client acknowledges with `{"type":"ack","bytes":N}` once its terminal has consumed `N` more bytes of what it was
  sent; it may batch them, as long as it acknowledges well before the window is used up (the web client does so every 64
  KiB, and sends `{"type":"ack","bytes":0}` as its socket opens, so the window applies from about the start). Output the
  credit holds back waits in the daemon, per client; once more than 4 MiB of it waits, it is discarded and replaced with
  a fresh paint of the screen without history, behind a replay mark, taken at that point in the output, so live output
  follows it with nothing lost or repeated. A client that stops reading is not disconnected: when it reads again it is
  sent that paint rather than the backlog. The daemon never waits on a client: the program is not throttled by a slow
  client, and no client holds up another. The window applies from a client's first acknowledgement on: a client that
  sends none, written before acknowledgements existed, is sent output as fast as its socket takes it, and falls back to
  fresh paints by the cap alone.

## `POST /hook/:session/:launch` and `POST /hook/:session` — hook callback

Every hook a launch configures names the launch after the session: the id its processes are tagged with, fresh for
each launch. An event from a launch whose process has ended (one the agent posted without waiting for it, arriving
once the end was seen, perhaps after the session was launched again) is then ignored whenever it arrives, except where
it closes the turn that end cut short; only launches of the running daemon are known. A hook a launch of an earlier
build configured posts to `/hook/:session`, naming no launch, and is applied as before: a late report is told from a
current one only while a launch holds the session, by the conversation it names. A holder relays the path's mark,
`<session>/<launch>` or `<session>`, as the relayed request's parameter.

A provider can interpret a hook from the main conversation as a live context measurement. The collector uses the
report only for the launch that posted it. The callback must name a current or reserved launch of the session.
A report can give either the window alone or the live size and window. An explicitly unknown live size clears
`Session.context` until another figure is available.

Body is the hook's stdin payload verbatim, or empty. The event is read from the payload
(`hook_event_name` / `hookEventName`), which is why the shared script for hooks that name their event takes no arguments —
Codex derives a hook's trust hash from its handler definition, so a per-event command string would need a hash per
event as well. The route also takes an optional `event` query parameter (percent-encoded, beside `key`): the name of the
event for a payload that names none, which is what `octoboardd hook --event <name>` sends for an agent whose hook
command is registered once per event. It applies only to such a payload: a name the payload carries wins, and an empty
or unreadable `event` (a duplicated one, say) counts as none, never as an error. The name is queued beside the body,
which stays as posted. A request a holder relays carries it in the `Relay` frame's optional `event`; a holder of an
earlier build drops it, so a payload naming no event is then applied with no name, which is logged and ignored. Answers `200` with an empty body at once, before the event is applied, and never
steers the agent (an empty `200` is Claude Code's "no decision"): the injected hook script is shaped to fail silently
and fast, because every agent surfaces a failing hook to the user. The event is then applied on a queue of the
session's own, so a session's events take effect in the order they arrived; at most 256 wait per session, and past that the newest event takes the place of the one last in line (the event being applied is never touched).

The caller is `octoboardd hook --session <id> --launch <launch> --port <port> --key-file <path>`, except for a Claude
Code of version 2.1.63 or later, whose `--settings` carry a `"type": "http"` hook that posts to this route itself
(`http://127.0.0.1:<port>/hook/<session>/<launch>?key=<key>`), so a hook event costs no process. It sends the same JSON body;
what keeps a web page from reaching the route is the `Host` and `Origin` check and the key above, which the URL carries.
Claude Code's HTTP hook is synchronous, which is why the answer does not wait for the event to be applied; a daemon that
is unreachable, or does not answer within the hook's 3 s timeout, shows a non-blocking error notice in Claude Code's
transcript where the command form would have swallowed it. A Claude Code whose settings carry an `allowedHttpHookUrls`
that leaves this URL out would skip the hook silently, so such a launch (the user's settings, the project's two, and the
managed settings file are read) is given the command form instead; a policy delivered by MDM profile or the claude.ai
console cannot be read, and is a known limitation.

## `POST /git-ref/:session` — a session's git reporting branches it created and refs it moved

Not part of the application's interface. This is how `octoboardd git-ref --session <id> [--port <port>] [--data-dir
<path>]`, which a project session's `reference-transaction` hook dispatcher starts in the background with the path of
the key file in `OCTOBOARD_DAEMON_CREDENTIAL_PATH`, reports a committed transaction's created branches, and, with
`--moved`, that it touched `HEAD`, a local branch or a remote-tracking branch:

```
{ cwd, git_dir?, head?, refs: [{ name, oid }], moved?, unix_time }
```

`cwd` is the directory git ran the hook in and `git_dir` the `GIT_DIR` it set, if any (relative to `cwd` when relative),
both wire paths; `head` is the branch (`refs/heads/...`, a wire path) the git had checked out while the transaction was
prepared, absent for a detached `HEAD`; `refs` holds each created reference's full name (a wire path) and the object id
it was created at, and may be empty; `moved` (absent means `false`) has every project of the repository git ran in
re-read and published as a `project_git_status`, locally and coalesced per repository
(`docs/product/project-git-status.md`, "Following changes to the repository's refs"); `unix_time` is when the report was
made, in seconds. Answers `200` with an empty body, or `400` for a body that does not parse, and records the created
branches afterwards as "Comparing two branches" describes; the reporter ignores the answer. Beside the responsible
session, each recorded branch keeps its target branch, the local branch it was created from (read from the first line of
its reflog, `branch: Created from <start>`: a local branch, the local branch behind a remote-tracking one, or for `HEAD`
the reported `head`; a reftable repository has no reflog and takes `head` whatever the start point was), and its fork
point, the reported commit.

The report, like the gate's question below, goes first to the launch's route: the port the dispatcher passes (the
session's `OCTOBOARD_DAEMON_PORT`: its process holder's, or the daemon's for a terminal the daemon runs itself) with the
key in the key file. That route is gone once the session has ended — the key file goes with the session's scratch
directory, the holder revokes the launch's key and exits once it runs nothing — so where there is no port, the key file
is missing, unreadable or empty, the port answers `401` or `403`, or nothing listens on it, the request goes to the
daemon's own route of the same path instead: the port the daemon's owner record (`daemon.owner`) names, provided the
process it names still runs, with the key its key record (`daemon.key`) holds for that process. A holder's `503` (no
daemon linked within its deadline) or `502` (the daemon lost mid-call), a timeout, or any other answer is not retried
there, and the key read from the daemon's key record is never sent to the port from the environment. With neither route
usable nothing is sent. The daemon processes a report or question for any session whose record it has, stopped and
archived ones included; one for a session deleted since is dropped (`null` from the gate). So a job a session left
running after it ended still reports what it creates and is still gated. The report's deadline is 3 s on the launch's
route (long enough for Windows to refuse a connection to a port nothing listens on) and 1.5 s on the daemon's.

That daemon is the one running against the data directory the dispatchers are under (`<data>/githooks/<hash>/`),
which the dispatcher passes as `--data-dir <path>`; the home directory of the helper's own environment comes from the
session's shell and may be another daemon's. Without `--data-dir` the helper uses its own data directory.

The dispatchers run the installation's entry point (the path the daemon was launched by), not a holder's copy of the
build, so a later build's `git-ref` and `gate-hook` may serve the dispatchers an earlier one wrote: the arguments above
(`--session`, an optional `--port`, an optional `--data-dir`, `--moved`, `--head`, the refs after `--`, the gate's hook
subcommand) and the variables (`OCTOBOARD_SESSION_ID`, `OCTOBOARD_DAEMON_PORT`,
`OCTOBOARD_DAEMON_CREDENTIAL_PATH`) stay accepted across versions, and a command line without an argument a later
build added still parses. Not the other way round: an earlier build installed in place of a later one refuses the
arguments that build's dispatchers added, so its `git-ref` reports nothing and its `gate-hook` lets git through.

## `POST /revert-gate/:session` — a session's git asking whether the revert gate applies

Not part of the application's interface. This is how `octoboardd gate-hook --session <id> [--port <port>] [--data-dir
<path>] <hook>`, which a project session's `reference-transaction` and `pre-push` hook dispatchers start in the
foreground, with the path of the key file in `OCTOBOARD_DAEMON_CREDENTIAL_PATH`, when git moves an existing branch or
pushes one, gets the inputs it runs the revert gate with, in its own process, by the launch's route or the daemon's as
`POST /git-ref/:session` describes. Its deadline is the holder's relay deadline plus 2.5 s on the launch's route, which
a holder may hold while no daemon is linked, and 2.5 s on the daemon's:

```
{ cwd, git_dir? }
```

`cwd` and `git_dir` are as in `POST /git-ref/:session`. Answers `200` with `null` for a hook that is to skip everything
— a session that is gone or is no project's, or any failure — and otherwise with the gate's inputs, the verdict on the
repository, or both as follows. While the setting `keep_sessions_in_own_project` is on (read at every request) and the
repository the hook ran in belongs to another registered project and not to the session's (another project in the
session's own repository, a linked worktree of it included, is the session's own; a repository no project is in, or one
the daemon cannot trace, is not another's), it answers `{ foreign_repository: { project, tool } }` alone: `project` is
the name of the project the repository belongs to and `tool` the session's agent's own name of `request_session`, which
the refusal names as where the work goes. It is decided first, so the project's `revert_gate` setting does not turn it
off, and it carries none of the gate's inputs, so that a hook that predates the verdict cannot read the answer and lets
git through. Otherwise the answer is `null` for a repository other than the one the session's project is in or the
project's effective `revert_gate` setting off (read at every request, so turning it off reaches running sessions at
once; `development` plays no part), and else
`{ guard: [branch], targets: [[branch, target_branch]], fork_points: [[branch, commit]] }`:
`guard` is the repository's default branch (what a `refs/remotes/<remote>/HEAD` file names, `origin` preferred and else
the first remote in byte order; empty for a repository with none; only a reftable repository, which has no such files,
asks `git`), and the other two are the repository's recorded target branches and fork points, leaving out, where the
repository keeps reflog files, a record whose branch has been deleted and made again since. A hook newer than the
daemon reads an answer without a verdict as the inputs alone. Answers `400` for a body that does not parse.

The hook refuses a prepared reference transaction (`reference-transaction` with its `prepared` state) that the answer
gives a `foreign_repository` for: it prints on stderr where the session's work goes instead (name the project, keep the
changes as they are, call `tool` for a session of that project and hand the uncommitted files over) and exits 3, as a
revert gate's rejection does, with `REVERT_GATE_SKIP` set or not; with it set the hook still asks the daemon, for this
verdict alone. Any other hook, `pre-push` included, lets the git command through on a verdict. The hook lets the git
command through whenever it gets anything else, and so also where the daemon does not answer: the refusal needs the
daemon's word. On a non-2xx answer it also prints one line on stderr saying the gate did not check the update, because
the daemon refused (4xx) or failed (any other status) the call, unless `REVERT_GATE_SKIP` is set.

## `octoboardd guard-hook --list <file> [--fired-by <mark>]` — keeping a session's file edits to its own project

Not part of the application's interface, and not a route: this is the synchronous `PreToolUse` command the adapters of
Claude Code, Codex and Grok Build inject, before the agent's file-edit tools, into a project session launched while the
setting `keep_sessions_in_own_project` is on. It never contacts the daemon (it takes no port and no key) and costs no
round trip per edit: it decides from the list the launch wrote into the session's scratch directory
(`~/.octoboard/run/<session>/cross-project-guard.json`, owner-only), which holds the roots of the session's own project
and its repository, the roots of every other registered project, the directories that pass whatever project holds them
(the agents' configuration directories, Octoboard's data directory and the system's temporary directories), and the
agent's name of `request_session`. A project registered after the launch is not in it.

It reads one `PreToolUse` payload on its standard input (the path a call writes is read from the payload's
`tool_input`; Codex's `apply_patch` names its files in the patch text) and prints one JSON line and nothing else when a
call targets a path inside another registered project:
`{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`, the
reason handing the work over to a session of that project through `request_session`. Every non-ASCII character in the
line is written as a `\uXXXX` escape, since the hook's output may pass through a shell that decodes it with a code page.
Otherwise it prints nothing, which lets the call go ahead. Which project a path is in is told by what it leads to
(device and inode of its nearest existing directory), not by its text; of the roots that hold it, the deepest wins, so
the session's own project, its repository wherever its working trees are, and the shared directories pass. It fails
open on every failure (a missing or unreadable list, a payload that is not one, a path it cannot tell) and always exits
0, whatever it printed; the command the adapters inject, and the per-session script for an agent that registers a hook
by its path, run it and then exit 0 themselves, so that a command line the mode cannot parse never reaches the agent as
a block. The agent's timeout for it is 10 s. The git layer of the same setting (above) catches at commit time what this
lets through.

For an agent whose launch's hooks also run for an agent started inside the session (Qwen Code), the command carries
`--fired-by <mark>`, text only the session's own agent process has on its command line (its launch's MCP configuration
file): once the payload is read, the call is decided only where the process that fired the hook, the nearest ancestor
that is not a shell wrapping the command (one whose command line holds the list's path), has the mark, read from the
process table with nothing started; elsewhere it prints nothing. Whatever cannot be told is decided, as `hook
--fired-by` posts.

## `octoboardd agent-helper --provider <id> --helper <name> [-- <args>…]` — a provider's helper command

Not part of the application's interface, and not a route: a command a provider's launch names for its agent to run
where the agent takes a command of the user's, run by the daemon's own executable so that no script or tool of the
host's is needed. It reads what the agent writes on its standard input, prints what the agent reads, contacts no daemon
and exits 0; an unknown provider or helper reads its input and prints nothing. The command line is a POSIX shell's,
`exec '<octoboardd>' agent-helper … 2>/dev/null`. Antigravity CLI's launch names its `title` helper as its title command
(`--settings` `title`), with the directory of the conversations' annotations as its argument: it prints the title of the
payload's `conversation_id` as the annotation keeps it, escaped, or nothing before there is one.

## `POST /context-window/:session` — a Claude Code session reporting its context window

Not part of the application's interface. This is how
`octoboardd status-line --session <id> --port <port> --key-file <path> …`, the status line command the Claude Code
adapter injects through `--settings`, reports the context window Claude Code gave it on stdin:

```
{ window }
```

`window` is `context_window.context_window_size`, a positive number of tokens; a status line input without one sends
nothing. Answers `200` with an empty body, or `400` for a body that does not parse or a `window` of 0. The window is
held in memory for the session and stored with its context (`Session.context`) once the session's records show a
size; the reporter ignores the answer. The command then runs the status line the user's and the project's own
settings files configure, read again on every run, with the same stdin. It passes on the exit status and stdout,
and keeps the first 64 KiB of stderr. A run that takes over five seconds or produces more than 64 KiB of stdout
is stopped and exits 1. With none configured it prints nothing.

## The daemon's standard input — what the application tells it

A daemon the desktop application starts (`--parent-pid`, with the application's pid) owns no terminal of its own to be
told of a quit through: it lives as long as the application does, and reads its standard input, whose write end the
application holds, for one thing. On Unix the application is followed by the process that has the pid as the watch
begins, pid and start time together, so a process given the pid once the application has ended is not taken for it; on
Windows the daemon holds the process open. Before every quit, and when the system ends the user's session, the application writes the line
`quit` (the text, then a line feed; surrounding white space is ignored) once, without waiting for an answer, after it has
left the quit record (below). A `quit` line read while a planned stop is asked for or under way asks for the ordinary
stop at once: it takes the planned stop's place or escalates it. A planned stop asked for after a `quit` line (by
`planned_stop` or `POST /planned-stop`) is made an ordinary stop. Any other line is ignored, and so is one that is not
text; a read that is interrupted or not ready is tried again, and only the end of the input or a read that fails for good
ends the reading. When the application's pid is gone the daemon lets the reader reach the end of the input (up to a
second), then:

- gone after a `quit` line: an ordinary stop, as the `shutdown` request makes: every process ended, every session left
  `interrupted`. It takes the place of a planned stop asked for and not yet begun;
- gone with no such line (a crash, a kill, the update restart, none of which writes it): a planned stop with no
  successor (see "`POST /planned-stop`"), which leaves every terminal running in its holder for the next launch to adopt.
  A stop asked for already stays the one made.

### The quit record

The line reaches only a daemon that is running and reads it. What makes a quit hold whatever became of the line is the
quit record, the file `application-quit` in the daemon's data directory (`~/.octoboard`). The application writes it
before the line, replacing the file whole (a temporary file renamed over it), on every quit and every end of the user's
session, whenever it had a daemon of its own that may hold holders: one stored now, running or still starting, one that
was up earlier in its run, or one it killed while that still ran. A run whose every daemon exited on its own before
its startup line, as one does when another daemon holds the data directory's lock, writes none, and neither does the
update restart. The application writes:

```json
{"version":1}
```

which names no holders (the record is **unscoped**). A daemon writes the **scoped** form, which names the holders to end,
each by the holder id and the process identity (`<pid>:<start>`) its registry file gives:

```json
{"version":1,"targets":[{"holder_id":"…","started":"…"}]}
```

An empty file (or one of white space only), a record with no `targets`, a record of a version above 1 or with none, and
a file that cannot be read or parsed are all taken as unscoped; the last two are logged as errors.

Every daemon start reconciles the record, whether or not the daemon was started with `--parent-pid`, under the instance
lock and before it adopts any holder or starts any terminal:

- **Scoping.** An unscoped record is rewritten scoped to the holders the registry lists at that moment; with none listed,
  the file is removed and nothing is ended. A scoped record naming no holders is removed.
- **Ending the targets.** A holder the record names, found at start or later, is never adopted or made the holder new
  terminals go to: it is refused as a holder outside the compatible range is, its terminals ended and the sessions they
  ran left `interrupted`. Every other holder is adopted as usual. A target whose process the daemon verifies but cannot
  link to is ended by that process, at start and on each later try, rather than tried again as a pending holder; one
  whose process cannot be verified is never signalled and stays in the record. A refused holder counts as ended only
  when the holder confirms that each of its terminals' programs ended; otherwise the daemon ends the holder's process and
  goes by whether it is gone, the sessions staying claimed meanwhile.
- **Previews.** The preview of an ended target's session is the screen rebuilt from the tail its holder kept, as adopting
  a crashed daemon's terminal rebuilds one; where there is no tail to show, it is the screen a planned stop saved for it,
  if any; where the tail still holds the mark of the handover that screen was saved at, whole, the preview is that screen
  with the output since the mark on it, exact where the raw tail rebuild is not.
- **Resolving.** A target leaves the record only once its ending is confirmed or the holder is found gone (a target with
  no registry file is gone at once), at that start or long after it: the record is rewritten without it, and the file is
  removed with the last target. A target is never dropped on a timeout. The record is rewritten or removed only while it
  still holds what this daemon last wrote; one the application has written again meanwhile, at a later quit, is left
  in place.
- **The wait.** The start waits up to 4 seconds for these endings before its startup line, so that the line still comes
  in time (the application waits 10 seconds for it, and the adoption takes up to 3). An ending still running then
  carries on in the daemon and resolves its target when it finishes; the wait bounds only the start, not the record.
- **Where holders cannot be set up**, nothing is ended and the record is left as it is.

Stated limits: a holder the previous daemon had launched that had not yet written its registry file when the record was
scoped is not a target, and is adopted; a record that cannot be rewritten stays unscoped, the start ending the holders it
listed all the same, and is scoped again by the next start to the holders listed then; a record the application writes
while a starting daemon is scoping it can be overwritten by that scoping. A record that cannot be removed is logged as
an error and is acted on again at every start until it can be.

## `POST /shutdown` — ending the daemon

The other way to ask for what the `shutdown` request on the control socket asks, for a caller that holds no WebSocket:
the desktop application sends it to stop its daemon when the user quits, after writing its `quit` note (see above), and
`octoboardd stop` sends it on Windows; the update restart sends `POST /planned-stop` instead. It takes no body, is
behind the guard like every route (the `key` query parameter is required), and answers `202` with an empty body at once.
The daemon then does what a termination signal makes it do: it ends every process it runs, leaves its sessions
`interrupted`, removes its port file and exits. A caller learns the daemon is gone from its process ending, not from the
answer. Where a host has signals, they remain a second way to the same end; where it has none, this is the way. During a
planned stop it reaches the daemon only on an already-open connection, where it escalates the planned stop (see
"`POST /planned-stop`"); the listener is closed once any stop has begun.

## `GET /key-check` — is this key accepted

Answers `204` with an empty body to any request that passes the guard, so a request that carries the launch key or the
owner key gets `204`, and a wrong or missing key gets the guard's `401` (a foreign origin or host `403`). It changes
nothing. A page uses it to tell a key the daemon refuses from a daemon it cannot reach.

## `POST /owner-key/rotate` — replacing the owner key

Replaces the owner key with a new one from the operating system's random source, writes it to `owner.key` and keeps it
in memory, so that the old key is refused from the next request on. Every control and terminal WebSocket the old
key admitted is closed at once; connections the launch key opened stay. It takes no body, is behind the guard like every route, and needs the
launch key itself: the owner key passes the guard but is answered `401`, so a page that holds only the owner key cannot
replace it. A caller reads the new key from `owner.key` (`octoboardd address --rotate` does). Answers:

| Status | When |
|---|---|
| `204` | The key was replaced; the body is empty |
| `401` | The request does not carry the launch key (the guard's `401` for a key that is neither) |
| `409` | The daemon holds no owner key, so serves no browser (remote access is off in the desktop application's daemon, its build carries no UI, or it could not open the way in or read or write the file); JSON body `{"reason": "no_owner_key", "message": "<English prose>"}`, and nothing changes |
| `500` | The new key could not be written; the old key stands, in memory and on disk; JSON body `{"reason": "write_failed", "message": "<English prose>"}` |

## `octoboardd proxy`, `address --json` and `connection` — another device reaching the daemon over SSH

The application on another device reaches a daemon through three modes of the `octoboardd` on the daemon's machine, run
there over SSH as the daemon's user. They are a contract between releases: the device's application and the machine's
`octoboardd` are installed and updated separately, so what follows only grows, as the protocol does within a generation
(see "Versions and compatibility").

**`octoboardd address --json`** (it takes no `--rotate`) prints one line on stdout, a JSON object, and nothing else
there:

```
{"owner_key": "<64 hex>", "generation": <number>, "daemon_version": "<release version>"}
```

`owner_key` is the key in `owner.key`, and `generation` and `daemon_version` are the daemon's own, read from the `hello`
(see "Versions and compatibility") it sends on opening a control connection on its owner endpoint, which is made with
that key, so the line is printed only once the daemon has accepted the key. A reader ignores a field it does not know.
The key is never in an argument, and it is on stdout alone.

**`octoboardd proxy`** connects to the daemon's owner endpoint and carries bytes both ways between it and its own
standard input and output until either side closes. It writes nothing else on stdout, whatever the outcome (its
messages are on stderr), and it reads no key: the client sends the owner key in its own requests, as a browser does,
and speaks this document over the connection. On Linux and macOS the endpoint is the browser socket, and when the
input ends `proxy` shuts the sending half down and carries on until the daemon closes, so the answer to a last request
is not lost. On Windows the endpoint is the owner named pipe (see "Remote access"), which has no half-close: once the
input has ended, `proxy` carries what the daemon still sends until it has been silent for two seconds, then ends the
connection, so a client that is done sends its last request and closes its side, and one that expects an answer to it
waits no longer than that for it to start.

Both modes find the running daemon as `address` does, waiting through a planned restart, and exit with a status that
says why they could not reach it, the reason on stderr:

| Status | Meaning |
|---|---|
| `0` | `address --json` printed its line; `proxy`'s connection ended, by either side |
| `1` | Anything else that failed: the key in `owner.key` is missing or unusable, or the daemon refuses it; the daemon's answer could not be read (for `address --json`, nothing is printed on stdout); the daemon is running but its record is not yet readable; `proxy`'s connection failed in the middle |
| `3` | No daemon runs |
| `4` | The running daemon has no owner endpoint: it takes no owner key (it is an earlier build, its build carries no UI, or its way in could not be opened), or it is the desktop application's daemon with Allow remote access off (browser access alone opens no owner endpoint) |
| `5` | The daemon has an owner endpoint but it cannot be connected to |
| `6` | No daemon runs, and this `octoboardd` is the desktop application's own copy, whose daemon runs only while the application does: the application is not running |

A client treats a status it does not know as a failure. `3` and `6` differ only in what can be done about it: a daemon
of the server form is started on the machine, the application's is started by opening the application there.

**`octoboardd connection`** prints the connection details another device sets itself up from, with no secret, as a QR
code (unless `--text`, which prints the text alone) followed by one line of text on stdout, a URI that is also what the
desktop application's daemon gives its Remote access section (see "Remote access"):

```
octoboard+ssh://<user>@<host>:<port>?fingerprint=<fingerprint>&octoboardd=<path>&name=<name>
```

`<user>` is the account the command runs as, `<host>` the host other devices reach the machine at (an IPv6 address in
square brackets) and `<port>` the machine's SSH port (22 by default); `--host` and `--ssh-port` give them, and
otherwise they are taken from the SSH session running the command, and the host, failing that, from the machine's own
name.
The three query fields are each left out when unknown, and in this order: `fingerprint`, the SSH server's host key
fingerprint as OpenSSH prints it (`SHA256:<base64>`, from the first of the ed25519, ECDSA and RSA host keys that can
be read); `octoboardd`, the path of this executable; `name`, the name the machine gives itself, unless it is the host.
Every component is UTF-8 percent-encoded except the characters a URI never reserves (and `:`, `/` and `@` in a query
value). A reader ignores a query field it does not know. Where the host came from, and any field that could not be
told, is said on stderr. It exits `0`, or `1` when the user's or the machine's name cannot be read.

## `POST /restart` — a planned restart

Asks for a planned stop (see "`POST /planned-stop`" below) after which the next daemon comes up on the same port, so a
client reconnects as it would after a dropped connection and finds every session still running, with its screen.
`octoboardd restart` asks for the same through this route wherever the daemon's key is recorded, and through a signal
outside Windows for a daemon whose key is not.
It takes no body, is behind the guard like every route, and answers `202` with an empty body at once; the caller learns
the restart is done from the daemon answering again. The key is kept only where the daemon starts the next one itself. A
daemon leaves the next start to a service manager only when it was started with `--service-managed`, which the
maintained systemd unit passes (a unit that passes it must restart the daemon on status 75, as
`RestartForceExitStatus=75` does), or when `SYSTEMD_EXEC_PID` equals its own pid and `INVOCATION_ID` is well formed,
which says it is a systemd service's main process (systemd sets `SYSTEMD_EXEC_PID` from version 248, so on an earlier
one the option is the only evidence); this is decided once, at start, and the choice of the next daemon
reads it. Such a daemon exits with status 75 after its planned stop and the service
starts the next one, which makes a new launch key, so a client holding the launch key must read the new one (the
handshake line) before it reconnects; a browser holding the owner key reconnects with it unchanged.
Any other daemon starts the next one itself in the background, as `octoboardd start` would, from the path it was invoked
by (made absolute where it was not, the last symlink left unresolved) when that names the image it runs, else from the
running image, and hands it its own key over standard input, followed by a second line, `after <pid>:<start time in
microseconds>`, naming itself, which the next daemon records as the daemon it took over from (a build that predates
the line reads the key alone). `--service-managed` is ignored on Windows, where no service
manager restarts the daemon, and does not combine with a subcommand. A next daemon that fails to start leaves the
sessions to the holders and the next start. Just before it removes its owner record and releases its lock for the next
daemon, the daemon writes `daemon.handover`, which the next daemon removes once it has recorded itself (see
`docs/product/files-octoboard-owns.md`), so that the command line waits for that one rather than take the free lock for
no daemon at all.

It is refused with `409` and a JSON body, `{"reason": "<reason>", "message": "<English prose>"}`, and nothing is stopped:

| `reason` | When |
|---|---|
| `clean_up_run` | the daemon was started only for the clean-up of an uninstall (a clean-up run) and stops when that is done; a successor would follow nobody and stay. Judged before every other reason |
| `follows_application` | the daemon follows the desktop application (it was started with `--parent-pid`), which starts the daemon it talks to itself |
| `holders_in_service` | the daemon leaves the next start to a service manager, and a process holder it started runs inside the systemd unit the daemon itself runs in, having no unit of its own, so the unit's stop would end every session and shell terminal that holder runs; such a holder counts from its start, and then while it runs a session or shell terminal of the daemon, until it is lost or its start fails. The refusal is decided atomically with admitting new programs there: once a restart is accepted, a session or terminal that would run inside the unit is refused until the restart completes |
| `agent_update_running` | an update of an agent's CLI is running (see "Agent CLI versions"), which the restart's exit would cut off mid-install; ask again once it has ended. An update requested once a restart has been accepted is refused with `daemon_shutting_down` |
| `daemon_update_running` | the daemon downloads and installs an update of itself (see "Daemon updates"), which the restart would end; ask again once it has ended |

A stop asked for before it, of either kind, stays the one made.

## `POST /restart-check` — what a planned restart would interrupt

What `octoboardd restart` and `octoboardd update` ask before a planned restart, to tell the user what it would interrupt
and ask first, as a window does with `handover_check`. The body is JSON, `{"holder_floor": "<version>" | null,
"target_version": "<version>" | null}`, the holder floor and version of the build the next daemon starts from; either may
be left out or `null` where the caller does not know it, and an empty body asks with neither. It is behind the guard like
every route, changes nothing of the sessions, and answers `200` with a JSON body; a body that does not read is `400`.
Before it answers, a daemon that updates itself learns of an update or rollback `octoboardd update` made under it, as at
its next check (see "Daemon updates"), unless the update lock is held. The answer:

| Field | Meaning |
|---|---|
| `verdict` | `safe` where nothing that asks would end; `interrupts` where the range is known and something listed would end; `may_interrupt` where the range is not known (as `handover_check`'s `known: false`) and something running may end |
| `known` | As in `handover_check`: both ends of the range were given and read |
| `sessions` | `[{"id", "title", "status"}]`: with a known range, the sessions `handover_check` lists, those not carried over, whatever they are doing (`title` and `status` empty where the record cannot be read); without one, every recorded session whose shown status has a process (`starting`, `working`, `waiting_user`, `dormant` or `idle`), as a window counts them. `status` is the status a client is shown, as the protocol names it |
| `shell_terminals` | `[{"id", "title"}]`: the busy ones among the shell terminals `handover_check` lists, a listed one the daemon no longer finds counting as busy; one at its prompt is closed by the restart too but does not count, as in a window |
| `unreached_shell_terminals` | How many shell terminals of holders not linked to yet `handover_check` lists; each counts, since whether one is busy is not known |
| `refusal` | `{"reason", "message"}` of the refusal a planned restart asked for now would meet (the reasons of `POST /restart`, and `stop_in_progress` while a stop or restart is under way), else `null`. Foreseen without claiming anything: the restart itself is judged again |

The rule is the one a window applies to `handover_check` before an update restart; the two are kept in step. A daemon
that predates the route answers `404`, which the command line takes as a daemon that cannot say what the restart would
interrupt.

## `POST /stop-check` — what a stop would interrupt

What `octoboardd stop` asks before it stops the daemon (or, on the desktop application's own copy, quits the application),
to refuse when the stop would interrupt work. It takes no body (`{}` is sent), is behind the guard like every route,
changes nothing, and answers `200` with `{"sessions": [{"id", "title", "status"}], "shell_terminals": [{"id", "title"}]}`.
It lists what the application's quit confirmation asks about, as the UI's `quitHolders` counts it: the sessions that are
starting, working, dormant or waiting for the user, or idle with work left running in the background (their `status`
as a client is shown it), and the shell terminals that are running and busy. Both lists empty means a stop interrupts
nothing. A daemon that predates the route answers `404`, which the command line takes as a daemon that cannot say.

## `POST /system-changes` and `POST /system-changes/clear` — the clean-up before uninstalling

What `octoboardd uninstall` asks the running daemon as its first step, and the desktop application's local window
asks its own daemon: which of the daemon's features have something in effect outside Octoboard's own directories, and
to clear all of it (see "The clean-up before uninstalling"). Both take no body (`{}`
is sent) and are behind the guard like every route; beyond it, both need the **launch key**: a request the owner key
admitted on the browser's way in, as a browser's and another device's are, is answered `401`, as `POST
/owner-key/rotate` answers it. The launch key is in a file only the daemon's user can read on the daemon's machine, so
the routes are for a process of that user on that machine.

`POST /system-changes` changes nothing and answers `200` with `{"changes": [SystemChange]}`;
`500` where the store cannot be read. `POST /system-changes/clear` clears everything the first lists and turns the
features behind it off (sharing is turned off for every account that shares or whose last change of sharing is
incomplete, one after another, each as `set_account_sharing` turns it off, so each broadcasts as that request does; one
that cannot be cleared does not stop the others), and answers `200` once all have ended, which may take minutes, with
`{"results": [SystemChangeResult], "failed": [...]}`, the results of the items cleared first.
The clearing runs to its end whether or not the caller is still connected. A daemon that predates the routes answers
`404`.

A `SystemChange` is an object told apart by `kind`:

| `kind` | Fields | What is in effect |
|---|---|---|
| `account_sharing` | `account` (id), `name`, `agent`, `config_dir` | The account shares its agent's default configuration, or its last change of sharing is incomplete: entries of `config_dir` are links into the default account's directory (see "Sharing the default configuration") |

A reader shows a `kind` it does not know as a modification it cannot name.

A `SystemChangeResult` is `change` (the `SystemChange`), and at most one of:

- `failure` (`code`, `params`, `message`, as an `error` reply carries them): the modification was not cleared and is
  still in effect. For `account_sharing` it is what `set_account_sharing` would have answered (`account_in_use` while
  sessions of the account work, and so on).
- `kept` (`dir`, `entries`): the modification was cleared, and the entries `entries` of the directory `dir` still hold
  data of the user's that it put there, which is not taken back because that would lose it. For `account_sharing`,
  the conversation history in the default account's directory. Absent when nothing stays, and when what stays could
  not be read.

`failed` lists each feature that could not tell what it has in effect, as `kind` (the `kind` of its modifications)
and `failure` (`code`, `params`, `message`); it is always present, and empty when there is none. Nothing of such a
feature is in `results`, and some of its modifications may have been cleared. The other features are cleared all the
same.

## `POST /planned-stop` — a planned stop

The other way to ask for what the `planned_stop` control request asks, for a caller that holds no WebSocket. It takes no
body, is behind the guard like every route, and answers `202` with an empty body at once. It is refused with `409` and
the JSON body of `POST /restart` (`reason` `holders_in_service`, `message`) in the case that one is, a daemon that
leaves the next start to a service manager (`--service-managed`) with a process holder running inside its own systemd
unit: the daemon exits 0, the unit stops, and that holder ends with every session and shell terminal it runs. The
`planned_stop` request fails with the code `holders_in_service` then, with no params; no new program is admitted in the
unit either, as with a restart. The ordinary stop (`shutdown`) is not refused, and the planned stop the daemon makes
itself for an application that is gone is never refused. A planned stop asked for while an ordinary stop (`shutdown`) is
already asked for does not replace it, and one asked for after the application's `quit` line is made ordinary (see "The
daemon's standard input"); an ordinary stop asked for before a planned stop has begun replaces it. A planned stop is
also what the daemon makes when the application it follows is gone with no `quit` note (see "The daemon's standard
input").

A planned stop leaves every program running for the next daemon to adopt, which a daemon without holders cannot do: there
it ends every session as an ordinary stop does. Otherwise the daemon stops the account quota runs and logins and applies
the hook events and program status reports already received, as an ordinary stop does, then:

- **Hands the terminals over.** Each holder is told; it marks the end of each terminal's output to this daemon and keeps
  what follows, with when each part of it was read, for the next one. A holder that does not answer within five
  seconds, or that takes no handover, has the terminals it had not marked by then left running as a crash would
  leave them (those marked before keep their saved screens); a link being opened again is waited for first, up to
  about 15 seconds.
- **Saves each handed-over screen**, once the daemon has read everything up to the terminal's mark, every answer to a
  query before the mark has been written to the program and acknowledged by the holder, and no client reply is owed or
  was lost, all within 3 seconds (a terminal that misses it is rebuilt from its tail, as one not handed over is): the
  screen with its whole scrollback, the program's status records, the colour-scheme mode and an escape sequence the
  output had begun and not ended, written with the handover's token to `restart-screens.json` in the data directory,
  owner-only. The file carries a format version; a file of an unsupported version, or one that does not read, is
  deleted. The next daemon reads it as it starts and keeps it: a screen is consumed when its terminal is adopted or
  ended, a holder's screens together in one private rewrite and before any answer to a replayed query is written (a
  rewrite that fails deletes the file, and the screens are rebuilt from the tails), and for a holder that is gone once
  the previews of its sessions are written. A holder's screens stay until it is linked to, and each planned stop
  replaces the file, carrying over only the screens of the holders still pending. It restores each screen whose holder
  reports the same handover, a whole tail since it and the screen's size, and replays only that tail over it, answering
  only the queries in it that are at most a second old and none the holder already answered while no daemon was linked.
  Any other terminal's screen is rebuilt from the tail and marked `screen_inexact`. A saved screen is itself marked
  inexact when it could not reproduce the terminal's state: an alternate screen over a normal one not known to be blank,
  a character set other than ASCII, changed tab stops or palette colours, a title stack the paint cannot push again, a
  cursor outside the scroll region in origin mode, a cursor the alternate screen keeps saved, or a character to repeat
  that cannot be set again. Such a screen is restored all the same, with `screen_inexact` set, and the program is asked
  to redraw it (the terminal is resized one row smaller and back) as for a rebuilt screen. Until it parts from the
  holders, the stopping daemon still writes the answers to queries before the mark and the replies of its clients to
  them.
- **Parts from every holder**, leaving each running, the holders it could not link to included.

What it keeps: no session is marked `interrupted` and no record changes; no shell terminal is closed, its record and
name are kept; nothing a session started is stopped, the process ledger left for the next daemon's reconcile; the
sessions held for a holder that cannot be linked to stay held. The connections already open are served until the daemon
exits, but whatever would change or end a terminal, or remove what one works in, is refused with the
`daemon_shutting_down` code from the start of the stop (see its row under "Coded messages"), and what operations
admitted before it are doing is waited for up to 5 seconds. Client resizes, activations and focus changes are held from
before the terminals are marked, so that the screen saved and the terminal's size stay as they were; the next daemon
takes the size of the clients as they reconnect. The messages still queued for running sessions are saved once the
terminals are handed over, to `restart-outbox.json` in the data directory (owner-only, in each queue's order, each with
an id that stays its own), and no message is accepted after that. The next daemon reads and deletes the file as it
starts, queues the messages again and writes them once its adoption is over, only into a session it adopted running the
same launch the message was queued for. Then the daemon removes its port file and its owner record and exits.

Escalation: a `quit` line on the standard input, a termination signal, or `shutdown` on a connection already open, read
while the planned stop is under way, cuts it short and makes the stop an ordinary one that ends everything: the
terminals not yet marked are not handed over, the readers and the answers are no longer waited for, the screens already
written stay in `restart-screens.json`, the previews of the sessions are kept, no successor is started and the exit
status is 0.

## `POST /channel/:session` — a session's extension channel

Not part of the application's interface. This is how `octoboardd channel --session <id> --port <port> --key-file
<path>` carries a session's automatic messages to an extension a provider runs inside its agent's process, for a
launch whose provider declares one, in place of the terminal. The launch gives the extension the helper's
executable and arguments in its private data file. The extension starts the helper with pipes and passes the
path to the key file. The key is the one
every helper of the launch carries, so on a holder it has to be the launch key of the session the path names, and the
holder relays the request to the daemon as it relays an MCP call.

The helper speaks lines with the extension. On its standard output, one JSON line per message to send as a user
message: `{"id", "text"}`. On its standard input, one JSON line per message whose outcome is known: `{"id",
"outcome", "reason"?}`, with `outcome` one of

- `taken`: the agent has the message; it runs it, or holds it for its running turn;
- `refused`: the agent refused it, for `reason`, and nothing of it was taken;
- `returned`: nothing of the message is left with the agent, its input box included. Before `taken` it means the
  extension could not give the message to the agent; after `taken` it means the agent gave it back unsent (as one
  does that held it for a turn the user cancelled), and Octoboard queues it to be written again
  (`docs/product/message-delivery.md`, "Messages held until a session can take them").

A line that does not read, or an outcome the daemon does not know, says nothing. The helper prints nothing else, and
exits 0 once its standard input closes, once the route answers a `4xx`, or once nothing answers on the port.

The request body is `{"instance"?: string, "outcomes"?: [{"id", "outcome", "reason"?}], "holding"?: [id], "wait"?:
bool}`, every field optional. `instance` is an id the helper makes up when it starts and sends in every request, so
each run of the helper is told from every other; requests that leave it out count as one instance. `outcomes` are
taken in first. A request with `wait` false is then answered at once. One with `wait` true is a long poll: it is
answered `200` with `{"messages": [{"id", "text"}]}` as soon as there is a message to hand over, or with an empty list
after about 20 seconds. `holding` lists the ids of the messages the helper has printed and posted no outcome for; a
message handed over before whose outcome has not come is handed over again only to a poll of the same `instance` that
does not list it, so an answer lost on its way loses no message, and the helper prints a message it holds only once.
A message is never handed to another instance than the one it was handed to: a helper started in place of another
(the extension reloaded, or started again by its agent) is handed only messages no helper was handed, since the
extension before it may have sent the rest to the agent, and a message whose helper is gone gets no outcome and ends
as one whose acceptance is uncertain (below). An extension therefore needs no memory of the ids it sent that outlives
it. A body that does not read is `400`. The route answers `404` where the session has no channel: it does not run, its
messages go through its terminal or a server of its provider's own, or its process has exited. A daemon or a holder
that predates the route answers `404` too (the holder for the path, the daemon for the relayed route it does not
know), so such a launch's helper exits and its messages go to its terminal. A holder with no daemon linked answers
`503`, and one that lost the daemon with the poll in flight `502`, as for an MCP call; the helper then asks again, and
the daemon that adopts the launch serves its channel. The daemon answers `503` too while the session is still being
started (it does not run yet and its launch is under way): the channel is there once the launch is registered, and
the helper asks again until then.

A `returned` after `taken` is taken in whenever it comes, even before the daemon has finished handing the message
over: the message is queued to be written again all the same.

What the daemon does with a message by what the channel says of it: with no poll waiting, or none picking the
message up within about 2 seconds, nothing of it left the daemon and it is written into the terminal; handed over and
`taken`, it is delivered; `refused`, it fails as a message the agent's own queue refuses does; handed over with no
outcome within about 10 seconds, its acceptance is uncertain and it is not sent again by any route
(`docs/product/message-delivery.md`).

## `POST /mcp/:token` — Octoboard's MCP tools

Not part of the application's interface. This is how a session's own MCP server — the `octoboardd mcp --session <id>
--kind <kind> --port <port> --key-file <path> --token <token>` child process each adapter registers — runs a tool call
against the daemon; the desktop application never calls it.

The key, as on every route, is the `key` query parameter. The token in the path is what says which session is calling.
It is issued per launch, dropped when that process goes away, and never sent by the caller as an argument, so a child
that rewrote its arguments still cannot act on another session. An unrecognised token is refused without detail.

A body of `{"listed": true}` is no call: the child sends it once, when it first answers a listing of its tools
(`tools/list`), and the answer is `{"ok": true}`. A launch whose agent offers Octoboard's tools to its model only from
then on holds what is written into it until this arrives or its bound has passed (see "Messages held until a session
can take them" in `docs/product/message-delivery.md`); for every other launch it changes nothing.

Request body is `{"tool": "<name>", "arguments": {…}}`. The answer is always `200` with `{"ok": true, "result": {…}}` or
`{"ok": false, "error": "<prose>"}`: a refused call is an outcome the model is meant to read and act on, not a transport
failure. Which tools a session may call follows from its kind, coordinator or worker capability, and current parent
relationship, and is checked here as well as in the child. A coordinator with a console parent keeps the coordinator
tool catalogue. Capability can change while a session runs, so every answer about a session the daemon knows also
carries `worker`, whether the session is a worker after the call, not merely whether it has a parent. The
`octoboardd mcp` child, started with `--worker` for a worker, switches the catalogue it announces to match and sends
`notifications/tools/list_changed` when it changes. A call to a tool in the other capability catalogue, but not in the
one the child last announced, is forwarded rather than refused in the child, so that the daemon decides and its answer
brings the child's catalogue up to date; a name in neither catalogue is a protocol error in the child. An agent that
checks tool names against the list it last received can still refuse such a name before the call leaves it, so the
notice that makes a session independent tells it to call `get_session` once with no arguments first, which brings its
list up to date.

Every argument named `title` names a session (`open_session`, `request_session`, `request_resume_session`,
`handoff_session`, `rename_session`, and `launch.title` of `create_scheduled_task` and `update_scheduled_task`), and its
description tells the agent to write it in the user's language: the one its instructions name under "The user's
language" where they have that section, else the one the user converses with it in, not that of the project, its docs
and code, or a brief; where its instructions name none, a session that takes work from a parent session uses the user's
language as the parent passes it on, else that of the parent's messages. The brief's `context` description asks the
parent to say which language that is.

A `request_session` or `request_resume_session` call, a `switch_session_account` or `handoff_session` call that the user
is asked to approve, and a call of a scheduled task tool that writes that the user is asked to approve, waits for the
user's answer, up to 8 minutes, below the 10-minute timeout the `octoboardd mcp` child gives every call it forwards. A
third limit is the agent's own on a tool call, and the three are kept in this order, 8 minutes < 10 minutes < the
agent's as Octoboard sets it:

- the answer limit is the shortest so that a call ends with an outcome the daemon chose, with room left under the
  forwarding limit for an approval given at the last moment to be carried out;
- the forwarding limit is what ends any call the daemon does not answer, and is generous because a `git clone` can take
  minutes;
- an agent that has a limit of its own has it **set** to the forwarding limit plus a minute when the session launches,
  so that the agent's limit is a known value above the forwarding one rather than a default that may fall either side
  of it (Codex's is measured and shorter; Grok Build's is documented as longer, and measurement only bounds it from
  below). Setting it regardless of where that default falls is worth it because giving up costs more for Grok Build —
  it cancels the call, which withdraws the request, while Codex only loses the call's result (see each agent's section
  in `docs/agent-cli-reference.md`). Claude Code has no such limit to set: it moves a long call to the background
  instead of ending it. The margin covers a call in normal operation: the forwarding limit bounds each read on the
  connection rather than the whole call, so a daemon that stalls partway through a response could still carry a call
  past it.

When the agent cancels one of those calls (`notifications/cancelled`; a `switch_session_account`, `handoff_session` or
scheduled task write that runs without asking is not one), the child closes that call's connection to the daemon, which
withdraws the request, and the agent gets a tool error saying the call was cancelled. Any other call, cancelled or not,
runs to its end in the daemon even when its connection closes part-way (the child exiting with the agent, say), so no
tool is left with its work half done; a `set_session_model` call gone by the end has its outcome written into the
caller's session as a message. The forwarding limit therefore ends only the agent's wait: the child tells the agent the
call may still finish and to check before calling again. The waiting, the endings and which waiting requests a later one
replaces are described in `docs/product/session-requests.md` ("Waiting for the answer", "How a request ends").

### The MCP server as a contract

These names reach the users' own instruction files and the agents' permission settings, so they are frozen: a later
release keeps them as they are.

- The server is registered with every agent under the key `octoboard` (`SERVER_KEY`). A project's own MCP server of
  that name is not supported: on Claude Code a colliding key means the project's definition is silently never spawned.
- Each agent shows a tool to its model under a qualified name: `mcp__octoboard__<tool>` for Claude Code and Codex,
  `octoboard__<tool>` for Grok Build. Role descriptions, notices and refusals name a tool qualified as the receiving
  session's agent shows it; the console session's instruction file, which every agent reads, and the tool descriptions
  use bare tool names.
- The tool call on this route is `{"tool": "<name>", "arguments": {…}}`, answered with `200` and `{"ok": true,
  "result": {…}}` or `{"ok": false, "error": "<prose>"}`, both carrying `worker` for a recognised session and a readable
  call, as described above; an unrecognised token or an unreadable body gets the `{"ok": false, …}` form without it.
- A tool takes the name of the control request whose operation it runs, even when it reaches only the caller's own
  sessions or project; a tool whose operation differs is another operation and has a name of its own (see "Names"
  below). Tool names follow the same verb rules as the requests.

### The tools of each role

| Tool | Console session | Project coordinator | Project worker |
|---|---|---|---|
| `settings_guide`, `add_project`, `update_project`, `get_console`, `update_console`, `get_settings`, `update_settings` | yes | — | — |
| `save_memory`, `list_memories`, `read_memory`, `delete_memory` | yes, its console's memory | yes, its project's place's memory | yes, its project's place's memory |
| `show_page`, `page_guide`, `list_pages`, `delete_pages` | yes | yes, with or without a parent | — |
| `open_session`, `instruct_session`, `interrupt_session`, `archive_session`, `resume_session`, `rename_session`, `set_session_pinned` | yes | yes | — |
| `get_session`, `list_sessions`, `read_session_history`, `list_session_branches`, `list_project_changes`, `list_project_branches`, `read_project_diff`, `list_agent_models`, `list_consoles`, `list_projects`, `list_archived_sessions`, `inform_session`, `list_agents` | yes | yes | yes |
| `archive_self` | yes | offered; accepted only without a parent | — |
| `session_moves_guide`, `handoff_session`, `transfer_branches`, `transfer_processes`, `switch_session_account`, `set_session_model`, `transfer_session`, `release_session` | yes | yes | — |
| `claim_branches` | — | yes | yes |
| `bind_to_session` | — | offered; accepted only without a parent | — |
| `request_session`, `request_resume_session` | yes | yes | yes |
| `scheduled_tasks_guide`, `list_scheduled_tasks`, `list_scheduled_task_runs`, `create_scheduled_task`, `update_scheduled_task`, `set_scheduled_task_enabled`, `delete_scheduled_task`, `run_scheduled_task` | yes, its console's tasks | yes, its own project's tasks | — |
| `extensions_guide`, `list_extensions`, `list_extension_files`, `read_extension_file`, `list_extension_marketplaces`, `list_marketplace_plugins` | yes | yes | yes |
| `refresh_extension_marketplace`, `check_extension_updates`, `add_extension_marketplace`, `remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`, `set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules` | yes | — | — |
| `report` | — | offered; accepted only with a parent | yes |
| `get_project` | — | yes | yes |

The role determines the catalogue; the parent relationship separately controls `report`, `archive_self` and
`bind_to_session`. A coordinator with a parent finishes through `report`, like a worker.

Every tool that changes a record runs the function the control request of the same name runs, so its
refusals (blank names, a model the agent does not offer, an account of another agent) and the events it
broadcasts are the same, and a write tool answers with the record as stored. The shapes shared by several tools:

- `accounts` is an object keyed by agent (a provider id, today `claude`, `codex`, `grok`); an agent left out is left
  alone. For a project each value is `inherit`, `default` or an account's id or name; for a console `default` (or
  `null`) or an id or name. A name is read among that agent's accounts only, an id of another agent's account is
  `unknown_account`, and results carry ids. The default account of an agent is the id `default` in `get_settings`.
- `launch` is an object keyed by agent of `{"model": …, "effort": …, "compatibility": …}`; a field left out is left
  alone, `null` or blank is the agent's own default. `compatibility` is an object of the agent's compatibility switches
  (the settings `get_settings` lists as `provider_settings` that make an agent read another agent's configuration) to
  `true` or `false` (the level holds its own value) or `null` (back to following the level behind it); a switch left out
  is left alone, and one the agent does not declare as such is a tool error. This is what lifts the user's-alone rule of
  the providers' settings for the compatibility switches at these levels (a console's two sets, a project's, a
  session's): the application-wide switch in `Settings`, which `get_settings` reads and no tool writes, and the approval
  modes stay the user's. Every tool that takes a model and effort takes `compatibility` beside them with the same rule:
  `add_project`, `update_project` and `update_console` inside `launch`, `project_session_launch`, and `open_session`,
  `request_session`, `request_resume_session`, `handoff_session`, `resume_session` and `set_session_model` as an
  argument of their own (`request_resume_session` and `resume_session` as `model` and `effort` are; `set_session_model`
  also accepts it alone as a change). Every tool that reports them reports the switches: a session's own held ones as
  `compatibility` (where it holds any), a console's and a project's `launch` with their held ones, and a project's
  `effective.launch` with every switch's value as a session of that agent launches with, the application-wide one where
  neither the project nor its console holds one.

`archive_self` takes no arguments and archives the caller, which only a session that reports to nobody does. It is
refused, with nothing changed, while the caller, or any session under it (bound to it, or bound to a project coordinator
bound to it), is locked, and while any session under it is not archived, running or interrupted alike. The refusal names
those sessions: a parent archives its sessions once their tasks are done, so an unarchived one means its task is not
finished. For one bound to a project coordinator, which the caller cannot archive itself, it advises waiting for the
coordinator to finish it or archiving the project coordinator. The answer is sent before the process is ended.

An agent's own archive — `archive_session`, `archive_self`, and the archive a `done` report with no open items brings —
removes the branches and worktrees bound to the sessions it archived as "Branches and worktrees bound to a session"
says, never forcing anything. `archive_session` waits for that removal and answers with `branches_left`, each item left
as `{kind, branch, path?, reason}` in plain text, and a `note` saying how to clean them up; it is absent when nothing is
left. `archive_self` answers before the process ends, so its `branches_left` is what the removal will leave as judged
before the archive; `report`'s answer names the same in its text. `archive_session` also takes an optional boolean
`keep`: with it nothing is removed and nothing is waited for, the branches and worktrees staying bound to the archived
sessions, and the answer carries `branches_kept: true` and a `note`. The kept branches stay bound to their sessions and
come back with them when those are reopened (a session under a project coordinator is reopened by its coordinator). The
note names the archived session's id and, since archiving a project coordinator takes the sessions under it too, the
branches each of those keeps; the archived session's own are not named, `list_session_branches` lists them. For a caller
that needs the branches now it says that `transfer_branches` with `from` the archived session moves its own, and that
the branches of the sessions archived with it are not the caller's to name as `from`: it reopens the archived session
with a `text` asking it to `transfer_branches` them from each of those to itself, then hands them on with `from` that
session once it is idle. This `keep` is not the control request's, which lists refused items the user chose to keep so
that they are not reported, and it never forces: there is no `force_remove`.

Scope: a console session changes only its own console and its projects (it reads other consoles' projects and sessions
like every role, see below), and reads the settings of its own only; `get_console` never returns the avatar
(`has_icon` says whether there is one) and `update_console` cannot set it, nor read or set the console's
`console_session_prompt`. A project session's `get_project` takes no `project`, only the optional `refresh` below, and
returns its own project only.
`rename_session` and `set_session_pinned` follow the rules of `instruct_session`: only a session bound to the caller,
never the caller's own and never a console session. Nothing here deletes a project or console, creates or deletes
another console, changes a project's path, source, host, remote or `trust_consent`, or writes an account or a trusted
directory.

- `get_session`, `list_sessions`, `read_session_history`, `list_session_branches`, `list_project_changes`,
  `list_project_branches`, `read_project_diff`, `list_agent_models`, `list_consoles`, `list_projects`,
  `list_archived_sessions` and `list_agents` (`list_project_changes`, `list_project_branches` and `read_project_diff`
  read the caller's own console's projects only, below; the third row of the table above, without `inform_session`,
  which writes) have one definition and one scope for every role: any session reads any session, and any console's
  project list and archive. What stays narrower is `get_project` (a project session's own project), `get_console` and
  `get_settings` (the console session's own console and the application's settings), and the writes. `list_consoles`
  answers `{ consoles: [{ console, name, yours }] }`, every console with the id and name that `console` takes, `yours`
  marking the caller's own.
- `list_projects` takes an optional `console` (an id, or a name that names one console), defaulting to the caller's own,
  so for a project session the console it is in, and an optional `project` (an id, or a name that names one project in
  that console; anything else is refused) that narrows either answer to that project, which is how a console session
  reads one project, `get_project` being the project sessions' own. Both answers carry `console`, the console's id. For
  another console it answers `{ console, projects }`, each project only `{ project, name, description, tags }` — what
  `request_session` and `request_resume_session` need to target it, with no sessions or settings; reads reach any
  console, writes stay in the caller's own. For the caller's own console it answers the same shape a console session
  gets, `yours` and `owner` worked out against the caller, each project with `project`, `name`, `host`, `path`,
  `source`, `remote_url`, `default_agent`, `pinned`, `tags`, `description`, `trust_consent`, `accounts`, `launch`,
  `effective`, `git_workflow`, `git_status` and `sessions`. `get_project`, `update_project` and `add_project` answer
  with the same entries without `sessions`. `default_agent`, `accounts` and `launch` are the project's own settings as
  stored (`null`, `inherit`); `effective` is what they resolve to under the project's console, by the code a launch
  uses: `{ default_agent, accounts, launch }`, the agent a session opens on when nothing names one (a session a project
  session starts runs on the starting session's own agent instead), per agent the account id (`default` for the agent's
  default account) and `{ model, effort }` (`null` is the agent's own default). A session's own choice, and the account
  `auto_select_account` or the starting session's account takes instead, come before it at a launch. A `remote_url` is
  always given without the credentials it carries, as `https://example.com/r.git` for
  `https://user:token@example.com/r.git`. A project's `git_workflow` is `{ "override": GitWorkflowOverride, "effective":
  GitWorkflowSettings }`: the project's own choices (`null` for an item that follows the application-wide value) beside
  the resolved values, each item taking the project's own choice else the current application-wide value.
  `squash_before_delivery`, `rebase_before_delivery` and `delivery` apply only while the resolved `development` is not `in_place`. A project's
  `git_status` is its `GitStatus` as the daemon holds it in memory (see `GitStatus` above), read without going to the
  remote or running `git`: `null` while the daemon holds none for the project (nothing has checked it since the daemon
  started, for example while no client has connected), else `{ repository, branch, detached, upstream, ahead, behind,
  activity, error, checked_seconds_ago }`, `activity` including `pushing` while a push runs. `error` has any credential
  in a URL it names removed, as `remote_url` has. `checked_seconds_ago` is how long ago the last check completed (a
  project with no repository or no remote has checks too), counted on the wall clock so a sleep of the machine is part
  of it, `null` when none has completed since the daemon started: the branch and counts are then only what the local
  re-reads gave, and in any case they may be stale by that age. A call starts a check only with `refresh`, an optional
  boolean of `list_projects` and `get_project` (default false) that runs what `refresh_git_status` runs for the projects
  the answer lists — the same one-minute floor and in-flight claim, so a project checked within the last minute, or
  being checked, is not started again, and with `auto_pull_repositories` on a branch that is behind and has not diverged
  is fast-forwarded as in any check — and waits up to 30 seconds for each of them to complete (one the floor skipped
  counts as complete) before reading the statuses. The answer then carries `git_refresh`, at the top for `list_projects`
  and in the project's entry for `get_project`: `{ finished: true }`, or `{ finished: false, unfinished, note }` with
  the ids of the projects whose check had not completed, which go on running. `refresh` is refused for another console's
  projects, which carry no status.
- `add_project` takes `tags`, `description`, `accounts`, `launch`, `pinned` and `git_workflow` besides its location
  (`git_workflow` as in `update_project`, except that an item absent or `null` follows the application-wide value, there
  being nothing to leave alone; every project a `parent` source adds takes the same values). A `git`
  `remote_url` must be an http(s), ssh or git URL (the shapes a configuration import clones from) without credentials in
  it, else `invalid_remote_url` and nothing is cloned.
- `update_project` takes `project` (id, or a name that names one project) and any of `name`, `description` (a string
  sets it; `null` or blank clears it), `tags` (replaces the list), `add_tags` and `remove_tags` (matched ignoring case;
  `tags` beside either is `conflicting_fields`), `pinned`, `default_agent` (`null` follows the console's
  `project_session_agent`, else its `default_agent`), `accounts`, `launch` and `git_workflow` (an object of the five
  git workflow items, each absent to leave alone, `null` to follow the application-wide value again, or a value; a bad
  `development` or `delivery` or an unknown key is refused by the tool, where the control request ignores an unknown key).
- `get_console` answers `console` (its id), `name`, `default_agent` (console sessions), `project_session_agent` (`null`
  follows `default_agent`), `accounts`, `launch` (the console session model and effort of each agent),
  `project_session_launch` (the pair a project session falls back to), `has_icon` and `workdir`. `update_console`
  takes `name`, `default_agent`, `project_session_agent` (`null` follows `default_agent` again), `accounts`, `launch`
  and `project_session_launch`, and a changed account reaches only console sessions opened afterwards, while a
  changed model or effort reaches the calling session on its next launch unless it was opened with its own. A changed
  `project_session_launch` reaches project sessions at their next launch, unless their project or the session sets
  its own.
- `get_settings` answers `auto_close_idle_shell_terminals`, `auto_pull_repositories`,
  `auto_delete_unresumable_archives`, `resume_sessions_on_start`, `keep_awake`, `keep_awake_when`,
  `daemon_update_check`, `daemon_update_channel`, `notify_session_waiting`, `notify_scheduled_task_failed`, `notify_scheduled_task_condition_not_met`, `notify_scheduled_task_started`, `memory_enabled`, `auto_select_account`, `interface_language`,
  `default_clone_dir`, `git_workflow` (the five application-wide values), `provider_settings` (`{ "<agent>": { "<setting>": value } }`, the
  value in effect of each setting the provider declares `shown_to_agents`, read-only; an agent with none has no entry),
  `agent_tags` (per added agent that has any, every agent while the added list is undecided), `accounts` (`id`, `agent`,
  `name`, `default`, `disabled`; never a config directory; a default account's `name` is the one the user gave it, else
  `Default`, and its id stays `default`) and `trusted_directories`. `update_settings` takes `auto_pull_repositories`,
  `auto_close_idle_shell_terminals`, `auto_delete_unresumable_archives`, `resume_sessions_on_start`, `keep_awake`,
  `keep_awake_when` (`always` or `working`, any other text refused), `daemon_update_check`, `daemon_update_channel`
  (`stable` or `beta`, any other text refused), `notify_session_waiting`, `notify_scheduled_task_failed`, `notify_scheduled_task_condition_not_met`, `notify_scheduled_task_started`, `memory_enabled`, `auto_select_account`, `interface_language` (a tag the interface offers, any
  other refused), `default_clone_dir` (blank resets it), `agent_tags` (an object of agent to list of strings, replacing
  that agent's tags, the rest left alone; checked and normalised like the control request) and `git_workflow` (an object
  of any of the five items, the rest left alone; a bad `development` or `delivery` or an unknown key is refused by the
  tool) through the function `update_settings` runs, so enabling the automatic pull fast-forwards the projects already
  behind at once.
- `open_session` takes `title`, `agent`, `account` (id or name, `default`), `model` and `effort` besides the brief; the
  account is read among the accounts of the agent the session will be of. A `model` or `effort` left out is the
  project's, else the console's project session value. The result carries `session`, `agent`, `account` (the id, or
  `default`) and `account_name` of the account the session opened on, the `model` and `effort` it was launched with
  (`null` is the agent's own default), `effective_compatibility` (every compatibility switch's resolved boolean), and
  with `branches` the `branches` moved and a `note`. `title` is the session's title, trimmed; left out or blank, the
  title is the first line of `brief.goal` cut to 48 characters. Left out, `agent` is the caller's own agent — unless
  that agent has been determined unavailable or is not on the added agents list, when the project's and console's
  default applies as for the `open_session` request while automatic selection is off. While `auto_select_account` is on,
  a left-out `account` is the account of the session's agent whose weekly quota resets soonest, among accounts that are
  usable (`can_open` in `list_agents`). A 5-hour, account-wide weekly, or credit-period window that is used up drops the
  whole account. The window that ranks is an account-wide weekly window, or a credit period of about a week
  (`window_minutes` from 6 to 8 days), whose `used_percent` is finite and below 100 and whose reset is strictly ahead. A
  model's own window, a 5-hour window, a monthly credit period, a reset that has passed or is missing, and a
  reading taken under another directory do not rank. When the setting is off, or no such account ranks, `account` for a
  session of the caller's own agent is the caller's own account (`Session.account_id`, the default account included)
  unless that account no longer exists or it is disabled (see `account_disabled`), its quota is used up by the reading
  held (see `account_quota_exhausted`) or the reading found it not logged in (see `account_not_signed_in`); a session of
  another agent, or one whose caller's account was passed over, takes the project's account for the agent, else the
  console's, as for the `open_session` request. With automatic selection on, the account and agent fallback rules in the
  settings description above apply; with no usable account, the session opens on the account that becomes usable soonest
  rather than being refused.
- `request_session` takes `kind` (`project` or `console`), `project`, `console`, `brief` and an optional `branches` —
  and the overrides of the `open_session` tool — and waits for the user's answer. `branches` is a list of local branch
  names in the project's repository to hand to the new session; each must be one the caller is responsible for (see
  `BranchOriginInfo`), and a call that names one it is not responsible for, names any for a console session, or names
  any for a project that is not in a git repository, is refused before the user is asked. On approval, once the session
  has started, their responsible session becomes the new session, a branch whose responsible session changed meanwhile
  being reported in the outcome instead, and a move that cannot be recorded being reported there too, with the caller
  still responsible for the branches; nothing moves on any other ending. A project session is in the named project,
  which defaults to the caller's own, and may belong to any console; a console session is in the named console,
  defaulting to the caller's own. The new session has no parent and the caller carries on unchanged. `title` is read as
  for the `open_session` tool, and so is a left-out `agent` when the session is in the caller's own console; in another
  console the agent is that console's and its project's, as for the `open_session` request. A left-out `account` follows
  the weekly pick while `auto_select_account` is on, in either console. When the setting is off, or no such account
  ranks, a session in the caller's own console takes the account the `open_session` tool would while the setting is off,
  and a session in another console takes that console's and its project's. See `docs/product/session-requests.md`.
- `request_resume_session` asks the user to resume a conversation by its id, with what the new-session dialog's Resume
  conversation tab gives the user and the same limits, and waits for the user's answer. It takes `conversation` (the
  agent's own conversation id, a UUID in any spelling; an Octoboard session id is not accepted), and optionally
  `project` (an id, or a name that is unambiguous; a project session defaults to its own project, a console session has
  to give one), `title`, `model` and `effort`. There is no argument for an agent, account, branches, a parent or a
  message to deliver: afterwards `inform_session` reaches the session. The conversation is located as
  `locate_conversation_to_resume` does it for `project`, and what the tab could not do is refused in prose before the
  user is asked, changing nothing: a `conversation` that is not a UUID (`resume_id_invalid`), a project that does not
  exist or is ambiguous, a conversation held by a session of another project (naming it and the project to ask in) or by
  a console session, one that no session holds and no agent record holds, one held by the caller itself, by a session of
  the caller's (which `resume_session` resumes without approval), or by a session that is starting, working or otherwise
  not archived or interrupted, one whose session is being launched, a `title` for an interrupted session, a `model` or
  `effort` for a conversation a session holds, and what `resume_session` would refuse for a conversation its agent no
  longer has (`conversation_unresumable`). For an archived or interrupted session that holds the conversation, an
  approval reopens or resumes it as `resume_session` does, with no instruction, its parent staying as it is and its
  archived parents coming back with it; `title` renames an archived session after the reopen when it differs from its
  name. When no session holds the conversation and an agent's record of it is on the machine, the approval opens a
  session in the project, independent and with the user as its origin, on the agent and account that hold the record (as
  the tab does), named `title`, else for its project, with `model` and `effort` checked as for the `open_session` tool
  and the opening checks of the `open_session` request run before the user is asked. The result carries `action`
  (`reopened`, `resumed`, `opened`, or `already_running` when the session was running by the time of the approval and
  nothing was done), `session`, `kind`, `agent`, `title`, `console`, `project`, `owner`, `reopened_owners` (the ids of
  the parents the approval brought back), `renamed` (only when a name was given: `false` when it could not be) and a
  `note`. An approval that cannot be carried out, such as a conversation a session came to hold meanwhile, comes back as
  an error saying it was approved but not carried out. The caller carries on unchanged, is never made a parent, and the
  outcome is also written into its session as a message as for `request_session`. It shares the queue, the hand, the
  withdrawal and the answer with `request_session`, but not its setting: it is waived by `auto_approve_resume_requests`,
  read once when the call is made, and `auto_approve_session_requests` has no effect on it.
- `claim_branches` asks the user to make the calling project session the responsible session of local branches that have
  none, and waits for the user's answer; it is offered to project sessions only, workers and coordinators alike. It
  takes `branches` (a non-empty list of local branch names of the caller's project's repository, trimmed and named
  once, as `transfer_branches` reads them) and optionally `target_branches`, an object mapping a claimed branch to the
  local branch it will be merged into, which is recorded as the row's target branch (a branch left out has none). A
  branch is claimable when it is a local branch of the repository and either has no record, or its record names a
  session that no longer exists, or its record was made for an earlier branch of the same name. Everything is checked
  in prose before the user is asked, changing nothing: a branch that is not a local branch, one held by a session that
  exists, archived included (naming it, and saying who can move it to the caller with `transfer_branches` (the caller itself for a session of its
  own, its owner, or the owner they share) or that the user decides), one
  whose creation its reflog does not record (a reftable repository has no reflog files, so there the tip and the time of
  the claim stand in), a `target_branches` key that is not one of `branches`, and a target that is not a local branch or
  is the branch itself. The record written on approval has the shape attribution writes: the branch's first reflog
  entry as its birth, the caller as its responsible session with its created name cut to 80 characters, since the time
  of the approval. It is written under the repository's gate, each branch compared and set again, so a branch that
  became held meanwhile is listed in `not_claimed` rather than taken, and so is one older than every record Octoboard
  keeps for the repository (at most 1,000 branches), which the note words apart since asking again changes nothing. A
  session whose project was deleted meanwhile has the approval fail with that reason. The result carries `claimed` (each branch with
  `worktree`, `worktree_status` and `uncommitted_changes`, as `transfer_branches` gives them), `not_claimed` and a
  `note`, which also says that archiving the caller now cleans the branches up like its own. It shares the queue, the
  hand, the withdrawal and the answer with `request_session` (its `session_request` event has `action`
  `claim_branches` and the branches in `branches`; a session has at most one request of either kind waiting), but its
  setting is `auto_approve_branch_claims`, read once when the call is made. The outcome is also written into the
  caller's session as a message.
- `interrupt_session` takes `session`, one of the caller's, and runs the same function as the control request of that
  name: it answers with `interrupted`, `status` and `note` as `session_interrupted` carries them, and its refusals
  reach the model as their prose. A session that is not the caller's is refused in prose, as for `instruct_session`.
- `transfer_session` takes `session` (one of the caller's), `to` (the new parent) and `note`, and needs no approval:
  `Session.bound_to` changes, the session and the new parent are told in messages, and the note reaches the new parent;
  should a handoff archive the new parent while its notice waits, the notice goes to the session the moved session is
  bound to now, and the result's `owner` and `owner_kind` name that session.
  The new parent's notice is sent only while the moved session is still bound to the parent written to; released or
  bound elsewhere meanwhile, it is dropped, and the result's `note` says the session went to that parent but has left it
  since and that the notice was not sent, without suggesting `inform_session`. A notice already written, queued or kept
  before the session left is not withdrawn.
  `bind_to_session` takes `owner` and `summary`, which reaches the parent as the caller's first report. Both refuse, in
  prose and changing nothing, a parent that breaks the rules a binding keeps; see "Who can own a session" in
  `docs/product/changing-session-owners.md`. `bind_to_session` runs the same function as the control request
  `bind_session`, so its refusals carry the same codes, reaching the model as their prose.
- `release_session` takes `session` (one of the caller's) and optionally `note`, and needs no approval: it runs the same
  function as the control request of that name, so `Session.bound_to` is cleared and the session is told in a message
  that it has no parent. A non-blank `note` of at most 4000 characters is appended to that message, quoted and marked as
  its former parent's parting note; a blank one is ignored, and a longer one is refused in prose, changing nothing. It
  is allowed whatever the session's state, refused in prose for one that is not the caller's, and answers with `session`
  and a `note` saying whether the session was told. The caller is not messaged: it knows. For a session with no process
  the `note` is stored with the owed notice (below), in the same write as the binding change, and told at the next
  launch while the release is still the latest change of parent. A message that could not be written to a running
  session keeps the note owed the same way, as long as the session is still independent. A later change of parent drops
  the note, and the launch that delivers the notice clears it with the count it read. A change of parent (a release, a
  `transfer_session`, a handoff that moves the sessions of the original) is told to a session that is not running when
  it next launches or resumes. The daemon keeps a count of owed notices for the session, outside the record clients
  read, and marks it while it holds the claim that keeps a launch out, deciding there whether the session has a process.
  The launch reads the count before it writes anything, puts a notice built then from the binding as it stands ahead of
  that launch's own instruction (Claude Code and Grok replay what they were first told of their parent on every resume)
  and, once the process has started, clears the count it read, so a change marked since stays owed. A launch that fails
  leaves it owed, and so does a message that could not be written to a session that was running. A later change replaces
  an earlier pending one, since the notice states the parent as it stands. A `transfer_session` takes a session with no
  process for the same reason; only the new parent must be running.
- `handoff_session` takes `session` (one of the caller's), `agent`, and optionally `account`, `title`, `model`, `effort`
  and `note`: it runs the `handoff_session` request's operation on the session, with `note` quoted in the receiving
  session's opening prompt and `title` (trimmed; left out or blank, the original's displayed name, task title included)
  as its created name. The receiving agent's own task title is followed separately as for any new session. A left-out
  `account` follows `auto_select_account` while it is on. When it is off, or no account ranks, it is the caller's own
  when `agent` is the caller's own agent and that account still exists, is not disabled, is logged in and has its quota
  not used up; otherwise it is the `handoff_session` request's. Unless `auto_approve_handoffs` is on, the user is asked
  first, in a form that starts on what the call asked for (the account settled as described; the title the agent wrote
  is not shown, the note is, as the event's `prompt`) and lets them change the agent, account, model and effort; the
  call waits as `request_session` does (the 8-minute limit, the hand, a request withdrawn when the call's connection
  drops or the agent cancels it), and returns the result of what was done, or an error saying the user refused or did
  not answer and that nothing was changed. It is refused before the user is asked for what could never be done: a
  session not the caller's, a session in the middle of a turn, the session's own agent, and what opening the receiving
  session refuses, except an account whose quota is used up or that is not logged in, which the user can replace in the
  form and which is refused at approval. The receiving session takes the original's place, so it reports to the caller
  as the original did, and the caller is not sent the message that tells a parent of a handoff. The result carries
  `session` (the receiving session), `agent`, `account`, `account_name`, `model` and `effort` (where set), `archived`
  (the original), `branches` and `owned_sessions` (what moved; `branches` is `[]`, with the reason in `note`, when the
  branches could not be moved), and a `note`. A session that is not the caller's, and anything the `handoff_session`
  request refuses, is refused in prose and changes nothing. - The scheduled task tools take the control requests'
  arguments and return what they return, in the conventions of the other tools. Scope: a console session reaches the
  tasks of its own console (console tasks and those of its projects), a project coordinator those whose `project` is its
  own project; a task outside it is refused in prose as one that is not among the caller's tasks, whether or not it
  exists, and `project` names a project by id or by a name that is unambiguous in the caller's console.
  `list_scheduled_tasks` takes no arguments and returns `tasks` (the caller's tasks, oldest first, each `{id, console,
  project, launch, prompt, schedule, enabled, auto_archive, catch_up_hours, script, script_running, next_run_at, last_run_at, created_at,
  updated_at, run_sessions}`; `launch`
  is the stored `{title?, agent?, account?, model?, effort?, compatibility, bound_to?}` of the protocol type, `account`
  an account id) and `time_zone` (as in `scheduled_tasks_listed`; null when the zone has no IANA name).
  `list_scheduled_task_runs` takes `task` and returns `task` and `runs` (the protocol's `ScheduledTaskRun`s, most recent
  first). `create_scheduled_task` takes `schedule` (the protocol's `Schedule` object, `kind` and its
  fields) and `prompt` (blank only for a task whose script's condition is `never`, which may then leave it out), and
  optionally `launch`, `enabled` (default true), `auto_archive` (default false), `catch_up_hours` (default 0; one of 0, 1, 6, 12, 24, 72 and 168), `script` (the protocol's
  `ScheduledTaskScript` object, `{source, condition, timeout_seconds?}`; `null` is none) and, for a console session, `project` (an id or name; left
  out or `null` makes a console task; a coordinator's task is always its own project's, which it may name and which
  `null` is refused for). `launch` is `{title?, agent?, account?, model?, effort?, compatibility?, bound_to?}` with the
  settings of the `open_session` tool of the same name, where `account` is an id or name among the accounts of `agent`
  (among all accounts when no `agent` is named, refusing a name that fits several agents) or `default` or `null` for the
  default account, a blank or `null` `model` or `effort` is unset, and `compatibility` holds booleans only.
  `update_scheduled_task` takes `task` and, of `project` (a console session only, tri-state: left out keeps it, `null`
  makes a console task, a value moves it; a coordinator may name only its own project and is refused `null`), `launch`
  (replaces the task's launch settings whole), `prompt`, `schedule`, `auto_archive`, `catch_up_hours` and `script` (replaces the script
  step whole; `null` removes it), at least one of them, left out leaving the field alone. `set_scheduled_task_enabled` takes `task` and `enabled`; `delete_scheduled_task` and `run_scheduled_task` take
  `task`. The writes answer `task` (the task as stored, in the shape above) and a `note`, except
  `delete_scheduled_task`, which answers `deleted` (the id) and a `note`, and `run_scheduled_task`, which answers `task`
  (the id) and a `note` saying the run started in the background (its outcome is a run, in `list_scheduled_task_runs`).
  Unless `auto_approve_scheduled_task_changes` is on, each write asks the user first, as `request_session` does (the
  8-minute limit, the hand, withdrawal when the call's connection drops or the agent cancels), and returns the result of
  what was done, or an error saying the user refused or did not answer and that nothing was changed; a waiting request
  of the same tool for the same task is replaced by a new one, so several tasks' changes can wait at once; a create
  names no task, so it replaces nothing and several creates wait and are answered apart. What the operation would refuse
  (an unknown or out-of-reach task or project, a blank prompt, a schedule out of range, a one-off time that is not in
  the future, launch settings `open_session` would refuse, a `bound_to` that is no console session of the console, and a
  run while the daemon is stopping) is refused before the user is asked, and again when it is carried out, where the
  task and the target are also checked against what the caller reaches by then (a task moved out of its project
  meanwhile is refused). With the setting on, the operation runs at once, on a task of its own, and a call gone by the
  end has the outcome written into the caller's session. A coordinator cannot create a console task or move a task out
  of its project.
- The extension library tools run the control requests of the same names (see "The extension library" and the sections
  after it), and every session reads the library alike: it is the application's, not a console's. `list_extensions`
  takes no arguments and returns `extensions`, each `{id, kind, origin, name, description, version, auto_update, enabled,
  marketplace, marketplace_name, rules}` (`rules` the package's `ExtensionRule`s, in order; the absent optional fields
  are `null`). `list_extension_files` takes `extension` and returns `extension` and `files` (`{path, kind, size}`);
  `read_extension_file` takes `extension` and `path` and returns `{extension, path, size, content, media_type, truncated}`: `content` is the text of a text file and null otherwise, `media_type` the type of a recognised image (an image's bytes are not returned) and null otherwise.
  `list_extension_marketplaces` returns `marketplaces`, each `{id, name, format, source, revision, refreshed_at}`;
  `list_marketplace_plugins` takes `marketplace` and returns `marketplace` and `plugins` (`{name, description, version,
  installable, extension}`). A console session also has `refresh_extension_marketplace` (`marketplace`; returns
  `marketplace`) and `check_extension_updates` (no arguments; returns `updates`, each `{extension, version,
  latest_version}`), which change no package and run without asking, and the writes: `add_extension_marketplace`
  (`source`, `format?`; returns `marketplace` and a `note`), `remove_extension_marketplace` (`marketplace`; returns
  `removed` and a `note`), `install_marketplace_plugin` (`marketplace`, `plugin`, `rules?`) and `import_extension`
  (`path`, `rules?`), each returning `extension` (the package, in the shape above) and a `note`, with `rules`, when
  given, set on the new package in the same approval in place of its default rule; `install_extension_update` (`extension`; returns `extension` and a
  `note` saying whether a new version was installed), `set_extension_auto_update` (`extension`, `auto_update`; returns
  both and a `note`), `set_extension_enabled` (`extension`, `skill?`, `enabled`; returns `extension`, `skill`, `enabled` and a `note`), `delete_extension` (`extension`; returns `deleted` and a `note`) and `set_extension_rules`
  (`extension`, `rules`; returns `extension`, `rules` as stored and a `note`). Unless `auto_approve_extension_changes`
  is on, each write asks the user first, as the scheduled task writes do (a `session_request` of the action named like
  the tool, with `extension` saying what it asks; the 8-minute limit, the hand, withdrawal when the call's connection
  drops or the agent cancels; a refusal or no answer changes nothing); a waiting request of the same tool for the same
  package (or, for `remove_extension_marketplace`, the same marketplace) is replaced by a new one, and the writes that
  add something name neither, so they replace nothing. What can be told to be refused without carrying the write out
  is refused before the user is asked: an unknown package or marketplace, a plugin the marketplace does not offer, does
  not let Octoboard install or has installed already, an import path that is not absolute or holds nothing, an update
  or automatic updates for a package of no recorded marketplace, rules naming a console there is none of or more than
  32 rules, and deleting a `built_in` package (`extension_built_in`, as `delete_extension` refuses it), which can still be
  turned off. A change to the packages or their rules reaches sessions started or restarted afterwards only,
  which the descriptions say. `extensions_guide` (no arguments) returns `guide` (what the library is, that a change
  reaches only new and restarted sessions, and, to a console session, how its changes wait for approval; to a project
  session, that it only reads) and `tools`, each `{tool, when}`, the extension tools the caller is offered: the role
  descriptions and the console instructions name only `extensions_guide` for the library, to keep the console
  instruction file within its size budget, and leave the rest of the tools to it.
- `session_moves_guide`, `scheduled_tasks_guide` and `settings_guide` (no arguments) work the same way for the tools
  that move a session or what it holds, the scheduled task tools and the console session's settings tools: each returns
  `guide` (the family's rules for the caller's kind: which moves the user approves, what to send a restarted session,
  which tasks the caller reaches and whose a task's sessions are, that tasks and settings are the user's to have changed
  only when asked) and `tools`, each `{tool, when}`, the family's tools the caller is offered. `session_moves_guide`
  lists `bind_to_session`, and says what a binding changes, only to a coordinator without a parent. The role
  descriptions and the console instructions name only these guides for the three families, with the situations that
  call for each (a session's quota running low among them), and `page_guide`'s `pages` topic covers `list_pages` and
  `delete_pages`, which they name only alongside it.
- `transfer_branches` takes `branches` (a non-empty list of local branch names), and optionally `from` and `to`, each
  the caller itself when left out; it needs no approval. `from` is the caller or a session it owns, archived or not,
  `to` the caller or a non-archived session it owns, and they differ. Each branch must have `from` as its responsible
  session. While it is another session that is working, starting or waiting for the user (the stored status or the
  agent's, which can show a prompt, such as Codex's "Action Required" terminal title, before the record has caught up),
  `from` is refused with `session_working`; an interrupted or archived one is not. A session other than the caller is
  claimed (`session_already_starting` while a launch, resume or switch of it is under way) and `from`'s messages are
  held while everything is checked again and the branches move. It moves the branch records only and messages `from` and
  `to`, each unless it is the caller, archived or interrupted; the message to `to`, like the opening prompt of a session
  `open_session` or `request_session` hands branches to and the message of a `handoff_session` to the session taking its
  place, names each branch's recorded target branch (`target_branch` in `list_session_branches`) where it has one. The
  result carries `from`, `to`, `branches` (per branch moved: `branch`; `worktree`, the path when a worktree has it, else
  `null`; `worktree_status`, one of `checked_out`, `gone` (git's record of the worktree is left, the directory is not),
  `none` (no worktree has it) and `unknown` (the worktrees could not be read); and `uncommitted_changes`, `null` unless
  the worktree is checked out and its changes could be read), `not_transferred` and a `note`, which names any session
  that could not be told. `open_session` takes the same `branches` as `request_session` does, from a project session
  only, moved to the new session once it is running and named in its opening prompt, with `branches` (names of those
  moved) and a `note` added to its result. See "Transferring branches between sessions of an owner" in
  `docs/product/branch-responsible-session.md`.
- `transfer_processes` takes `processes` (a non-empty list of tree ids, as `processes` in `get_session` gives them), and
  optionally `from` and `to`, each the caller itself when left out; it needs no approval. `from` and `to` are each the
  caller or a session it owns, they differ, neither may be archived, and both must have a process running. Each tree
  must be one `from`'s launch holds now; a project's process, which no session holds, cannot be transferred. A `from`
  other than the caller that is working, starting or waiting for the user is refused with `session_working`; a session
  other than the caller is claimed (`session_already_starting` while a launch, resume, switch, model change, change of
  its account's sharing or handoff of it is under way), and `from`'s messages are held while everything is checked again
  and the trees move. All or nothing: a refusal moves no tree. The trees keep running and become `to`'s, stopped when
  its process ends instead of `from`'s; `from` and `to` are messaged, each unless it is the caller. The result carries
  `from`, `to`, `processes` (each tree moved, a `ProcessTree` as `to` now holds it) and a `note`, which names any
  session that could
  not be told. See "Moving processes between sessions" in `docs/product/background-processes.md`.
- `switch_session_account` takes `session` (one of the caller's) and `account` (an account's id or name, or `default`),
  read for the session's own agent: it runs `switch_session_account` on the session, which keeps its conversation.
  Unless `auto_approve_account_switches` is on, the user is asked first, in a form that starts on the account asked for
  and the session's model and effort, and lets them change each (the model and effort become the session's own
  overrides); the call waits and ends as the `handoff_session` call does. An archived session, an account the user
  turned off (`account_disabled`) and the account the session is on already are refused before the user is asked; an
  account whose quota is used up or that is not logged in is not, as the user can pick another in the form. The session
  is sent no message for it. The result carries `session`, `agent`, `account` (the id, `default` for the default
  account), `account_name`, `model` and `effort` (where the session has an override) and a `note`; the session comes
  back awaiting instructions, so the note tells the caller to send it the next step. A session that is not the caller's,
  an account of another agent, and anything `switch_session_account` refuses is refused in prose and changes nothing;
  the session must still be the caller's once the switch holds its claim.
- `set_session_model` takes `session` (one of the caller's) and an optional `model` and `effort`, at least one of
  them, given as the `model` and `effort` of `resume_session` are: it runs `set_session_model` on the session, without
  asking the user, since the session stays on its agent and account. On top of what that request refuses, it refuses
  in prose an archived session (pointing to `resume_session`), and with `session_waiting_for_user` a session shown
  `waiting_user` or `dormant`, whose prompt or view the restart would end, unless all it waits on is a usage-limit
  dialog (Grok Build's), which the restart ends as an automatic account switch does, continuing the turn the limit
  stopped; the session must still be the caller's once the change holds its claim. Values the session already has
  succeed as the request's do without `reapply` (changing nothing, even where its process runs other values). The session is sent no message for it. The change runs on a task of its own: a call
  dropped before it ends (its connection closed, the caller's process ended) leaves it to finish, and its outcome, the
  result's `note` or the failure, is then written into the caller's session as an approved request's outcome is. The
  result carries `session`, `agent`, `restarted` (whether its process was restarted), `model` and `effort` (where the
  session has an override) and a `note` saying that nothing changed, that an interrupted session takes the values at
  its next resume, or that it was restarted and either sent the prompt to continue (which the caller must not repeat)
  or is back awaiting its next step.
- `get_session` takes an optional `session`; left out, it reads the caller itself, which is how a session learns its own
  id. `list_session_branches` and `read_session_history` default to the caller the same way. An interrupted or
  archived session read with `get_session` also carries `resumable`: whether the agent still holds its conversation,
  judged from the agent's own records in the session's own account in the way `resume_session` does (see
  `conversation_unresumable`), though from the daemon's own environment rather than a launch's, so it can differ at
  the margin — `true` when it does and for a session with no conversation, `false` when it is proven
  gone, so `resume_session` would refuse it, `null` when that cannot be told, which `resume_session` lets through. A
  running session has no `resumable`. `get_session` also carries `processes`: for a session with a process running,
  the process trees its launch holds (`ProcessTree`s, see "Process trees"), the ids `transfer_processes` names; `[]`
  for any other session.
- `list_sessions` answers every running session but the caller's, in every console and project, console sessions
  included, with `owner`, `owner_kind`, `yours` and `your_owner`, narrowed by the optional `console`, `project`,
  `owner`, `yours`, `kind` (`console` or `project`, as `list_archived_sessions`'s) and `branch` (the name of a local
  branch: the sessions that are responsible for it, by the `branches` each carries) filters, all of which must match.
  The optional `status` picks which sessions are listed: `live` (the default) the ones with a process, `interrupted` the
  ones whose process ended without their being archived (the status each shows is `interrupted`; a session being
  restarted for a change of sharing counts as live), and `any` both; archived sessions are never listed, they are
  `list_archived_sessions`'s, and any other value is refused; `get_session` (whose optional `output_bytes`, 1 to 65536
  and 8192 by default, sets the length of the terminal output tail) and `inform_session` reach any session, whichever
  console or project it is in, while the tools that act on a session (`instruct_session`, `rename_session` and so on)
  stay with the session's parent. `inform_session` to an interrupted session keeps the information in the store until
  the session is resumed, and is refused for an archived one. It delivers information, marked as such and copied to the
  session's parent when it has one. See `docs/product/information-between-sessions.md`.
- `report` takes `summary`, `status` (`done`, `failed` or `needs_decision`) and optionally `open_items` and
  `owner_items`, each a list of strings. `owner_items`, added after the tool was frozen as an optional argument (the
  call shape is unchanged, and a call without it behaves as before), names items handed to the parent to carry out: the
  delivered report lists them apart from the open items, and they are not open items, so a `done` report whose only
  items are owner items archives the reporter as one with none does. Every other rule of a `done` report, the
  coordinator's refusal while a session bound to it is not archived included, reads only `open_items`. A synthesised
  report has neither list.
- `report` to a parent that is interrupted keeps the report in the same store, written into the parent once it is
  resumed, in the order it came among everything else kept for it, shared information included; its answer says it was
  kept, and a `done` report with no open items archives the reporter all the same. A report that waited for a parent
  that was handed off and archived meanwhile goes to the session that took its place. The daemon's notices follow the
  replacement the same way. A report to an archived parent is refused and nothing is kept, and so is one to a parent
  with no process that is not interrupted. A parent under a claim (a resume, an account switch, a handoff, a transfer of
  branches or a change of parent) is waited for, up to 15 seconds, before the report is judged; one still without a
  process then is refused as having none, and the refusal names the parent. What the daemon sends a parent of its own
  accord — a synthesised report, and the notices that a session ended on its own, waits for the user, or had its account
  switched automatically, or that the switch failed, the notice that a session stayed idle after its last report, and
  the notice of a handoff — is kept for an interrupted parent the same way and waits out a claim alike. The notice that
  the user released a session from its parent is the exception: a parent with no process is not told, and is not owed
  it. Each kept report and notice carries a line dating it and telling the parent to check the session before acting on
  it. A kept notice that a session waits for the user, or stayed idle after its last report, is dropped once any later
  report or notice about the same session is kept for that parent (shared information does not drop it), and at the
  resume it is dropped if the session no longer waits for the user, or is no longer `idle_after_report`. See
  `docs/product/reporting-to-owners.md`.
- `list_agents` answers `{ "auto_select_account", "agents": [{ "agent", "tags", "accounts": [...] }] }`: one entry per
  agent a session could be opened on, the added agents that are installed, in the user's added-list order (every agent
  while the list is undecided), each with its `tags` (the user's notes on the agent, `[]` when it has none) and its
  accounts. A removed agent is not listed, so its tags are not shown, and neither is an added agent that is not
  installed; one not detected yet is listed, its accounts not read yet. It takes an optional `agent` (a provider id,
  today `claude`, `codex` or `grok`), listing only that agent (every such agent when it is left out; one that is not
  listed gives `agents: []`), and an optional `refresh`: the accounts it lists are read again first where their last
  attempt is at least 60 seconds old, as are those of an agent that is installed but not added, which the daemon reads
  as well, without ever starting a quota window. An account the user turned off is neither listed nor read again, the
  caller's own included (`get_session` still names a session's account, which is how a session finds its own). Each
  account carries `can_open` and, when it is false, `cannot_open_reason`: the account is used up, or its last reading
  found it not logged in, or a change of its sharing is running, the reasons besides being turned off that automatic
  account selection passes an account over for, and that refuse a switch or a handoff onto it. A used-up account
  (`exhausted`) still takes a new session the caller names it for. The accounts of a provider that declares no quota
  window are listed with no `plan`, no `windows` and `exhausted` false: they have no quota to weigh. The result also carries `auto_select_account`, the
  setting of that name, read-only, so a session that cannot read `get_settings` knows whether an account it leaves out
  is chosen for it. See `docs/product/listing-agents-from-a-session.md`.
- `show_page`, `page_guide`, `list_pages` and `delete_pages` are the report panel's tools, offered to a console session
  and to a project coordinator, with or without a parent; a project worker has none. Pages are kept per session.
  `show_page` takes `title?` and `body`.
  A `markdown` or `callout` block can bind Markdown reference labels to file paths with
  `"image_files": {"shot": "screenshots/build.png"}`, and refer to them in its text with `![Build screenshot][shot]`.
  Bindings are local to the block. Relative and absolute paths must stay within the calling session's working
  directory (its project directory or the console's own directory), including worktrees kept inside it.
  The daemon embeds the file bytes as typed data URLs in reference definitions before storage. At most 30 files can
  be attached, and the expanded page must fit in a 2 MiB MCP request. An unreadable file or invalid image binding refuses the
  whole push. The daemon validates the page against the schema of each component's kind and the rules those cannot state, and stores and announces it
  (`page_created`) only when it passes; the answer is `{ "page": id }`. A page that fails is refused, nothing stored
  or announced, with an error naming the failing location as a JSON path (such as
  `body[2].children[0].options[1].value`), what is wrong, and the JSON Schema of the failing component kind, or of the
  page object when the failure is in it. `page_guide` takes a `topic`: `pages` (the page object, `section`, `markdown`,
  conditional display, and reading pages back with `list_pages` and withdrawing them with `delete_pages`), `forms` (the input fields and submitters, and the one-submission rule), `report-components`
  (`columns`, `tabs`, `divider`, `callout`, `key_values`, `stat`, `code`, `diff`, `copyable`, `table`) or `charts` (the
  `chart` and the part of an ECharts option it takes); the table of topics is one list in the daemon, to which a later
  kind of component adds its own. It answers `{ topic, guide, schemas }`: the
  topic's prose and the schema of each kind it covers, by name (`page` is the page object); a topic it has not is
  refused. `list_pages` lists the report pages the caller pushed, each with `page`, `created_at`, `content_bytes` (the
  size of its content as JSON) and `title` (`null` when it has none), or with `page` answers one of them in full as
  `{ page, created_at, title, content, submission }`. `delete_pages` withdraws
  pages the caller pushed, for good: `pages` names their ids or `all: true` takes every one, exactly one of the two. A
  named id that is not one of the caller's pages (another session's included) is refused as an id that names no page,
  and then nothing is deleted. It answers `deleted`, the ids removed (empty when `all` found none; checked and removed
  in one step, so a page two calls delete at once is reported by only one), broadcasts `pages_deleted` for them, and
  deleting the newest page makes the one before it the newest, the one `submit_page` accepts. A session that becomes a
  worker — `bind_to_session` to a project coordinator, or `transfer_session` of a coordinator to a project parent —
  loses the four tools, and every page it pushed is withdrawn at once as `delete_pages` with `all` would
  (`pages_deleted` is broadcast), so the panel stops offering their forms; a coordinator with a console parent keeps its
  pages. See `docs/product/report-panel.md`.
- `save_memory`, `list_memories`, `read_memory` and `delete_memory` are offered only while the setting `memory_enabled`
  was on at the session's launch, and refused at the call while it is off. They reach the memory the calling session's kind belongs
  to, resolved from the session, never from an argument: a console session's console's, or a project session's
  (coordinator or worker) project's place's, the project's `host_id` and stored `path`, which every project at that
  place shares whatever its console and which outlives the projects. A client reaches the same entries with the
  requests of the same names, and each change a tool makes is broadcast (`memory_saved`, `memories_deleted`). Every
  entry has an `id` the daemon gives it when it is created (8 lowercase letters and digits, unique within its memory
  and never given to another of its entries, a deleted one's included), a one-line `summary` (one sentence summing up
  its content), its only label, which need not be unique (1 to 200 characters after trimming), a Markdown `content`
  (not blank, at most 16,384 bytes), `created_at` and `updated_at` (milliseconds), `updated_by`, who wrote it last
  (`{ "kind": "agent", "agent" }` for a session's memory tools, `agent` the id of the session's agent, left out only
  for an entry whose agent no registered provider has any more; `{ "kind": "user" }` for a client's request) and a
  `version`, 1 when created and raised by every update; a console's entry also has
  `local`, whether it holds only on this machine. A memory holds at most 200 entries. `save_memory` takes `id?`,
  `version?`, `summary`, `content` and, for a console session only, `local?` (false for a new entry when left out,
  unchanged on an update): without `id` and `version` it creates an entry; with both, it updates the entry `id`, and
  a version other than the current one is refused, carrying the current entry as JSON after the reason; one of the
  two without the other, and an `id` that names no entry, are refused. Checked and written in one step, so of two
  saves naming the same version only the first is saved. It answers the entry as saved without its `content`, its
  `id` included. `list_memories` takes nothing and answers `memories`, each with `id`, `summary`, `local` (a console's
  only), `updated_at`, `updated_by` and `version`, the most recently updated first. `read_memory` takes `id` and
  answers the entry in full; `delete_memory` takes `id`, deletes it and answers `deleted`, the id. Each tool's
  description is worded for the session kind it is offered to. Deleting a console deletes its memory; removing a
  project deletes its place's only when the user asks (`delete_project`'s `delete_memory`). The console session's
  instruction file carries its console's index, and a project session's role description its place's index as it
  stood at launch (see `docs/product/memory.md`, "The index a session starts with").
- Every session a tool describes (`list_sessions`, `list_projects`, `get_session` and the rest) carries the facts the
  write tools depend on: `account` (the account's id, `default` for the agent's default account, as `list_agents` and
  `switch_session_account` name it) and `account_name`, never the account's directory; `observed_model` and
  `observed_effort` (what the agent's records show, `null` until reported) and `default_effort` (the effort the agent
  runs the observed model at by itself, `null` when the records name an effort or no model, or the catalogue gives
  none); `pinned`; `locked`; `idle_after_report` (true while a session with a parent is shown `idle`, has no
  `background_tasks` that is not `standing`, nothing queued for it and, for a coordinator, no session bound to it with a process, and its last
  report — its own or synthesised — was accepted for its parent (delivered, queued or kept, not left unsent) since a
  turn of it last opened, a turn Octoboard started with something of its own that needs no report back (such as a
  session request's outcome) not counting; false otherwise, and for a session with no parent; the parent is also sent
  one notice once this has held for 10 minutes, see `docs/product/reporting-to-owners.md`); and `branches`, the plain
  names of the git branches the session is responsible for (empty for none, and for a console session). It also carries
  `display_title` (the name the session list shows: the agent's current task title, a fullwidth bar `｜`, then `title`;
  `title` alone when the agent has no task title or it equals `title`), `agent_session_id` (the agent's conversation id,
  `null` until known; `request_resume_session` takes it as its `conversation`, and only when the user asked for that
  conversation), `origin` (`console` for a session started with the `open_session` tool; `user` for the user's own and
  for one opened through `request_session` or `request_resume_session`; a session that replaces another in a handoff
  copies the original's), `has_conversation` (a turn was taken; whether the agent still holds the record is not read,
  `resume_session` refusing as `conversation_unresumable` when it does not), `model` and `effort` (the session's own
  launch choices as `Session.model` and `Session.effort` carry them: a key absent when it follows its project's or
  console's setting, `null` for the agent's own default), `role` (`coordinator` or `worker`), and
  `owned_sessions` (its child sessions in any status, archived ones included, as the rules of `transfer_session` count
  them). Reading them runs no process: `branches` comes from the store and the reflog files, once per repository for a
  listing.
- Every session a tool describes also carries `queued_messages`, the number of messages queued for it and not yet
  written (the messages kept for it while it is interrupted included: shared information, and the reports and notices
  for a parent), and `writes_held`: `null`, or for a running session whose writes are held whatever its `status` reads,
  `{ reason, explanation }` with `reason` one of `starting` (its agent has not sent the signal that it is past its
  startup screens), `trust_confirmation`, `agent_dialog` (its agent is showing a dialog only the user can answer, such
  as Claude Code's "Resume this conversation?"; the object then also carries `dialog`, the dialog's code),
  `agent_action`, `agent_error` (its agent stopped on an error and may be showing a prompt only the user can answer;
  held for a couple of seconds or until a prompt is sent there, whichever is first), `handoff`, `sharing_change` (it is
  being restarted for a change of its account's sharing of the default configuration, and is resumed afterwards),
  `usage_limit` (its last turn stopped on its account's usage limit; Octoboard's messages are queued until a fresh
  quota reading shows the account recovered, a turn they did not start ends without failing, or it gets a new process;
  see `docs/product/messages-held-after-a-usage-limit.md`), `unsent_message`, or `submission_uncertain` (Codex's own queue may have accepted a message; it is not sent again,
  and later messages wait at most three seconds or until another prompt is submitted), and `explanation` in prose. See
  "Messages held until a session can take them" in `docs/product/message-delivery.md`.
- `list_agent_models` takes `agent`, an optional `account` (an account's id or name, or `default`) and an optional
  `project` (an id or name). With `account` absent, the account listed is the one a session of `agent` that the caller
  opened, or requested in its own console, now without naming an account would run on, chosen as `open_session`
  chooses it (automatic selection where it is on, the caller's own account for its own agent, the project's or
  console's reference), in `project`: a console session's choice among its console's projects, a console session when
  absent; a project session's own project, which is all it may name. It answers `{ agent, account, account_name,
  default_model, default_model_source, models, unavailable }`, `account` being the id or `default` and `account_name`
  its display name, each model `{ id, name, efforts, version?, available? }` and `unavailable` `null` or `{ code,
  message }` with `models` empty. It runs what the `list_agent_models` control request runs, cache included, and an
  account that does not exist or belongs to another agent is `unknown_account`. The `model` and `effort` of every tool
  that takes them, `launch` included, must be among what it lists.
- `read_session_history` takes an optional `session` (any session, defaulting to the caller) and optional `limit` (1 to
  100, default 20) and `before` (an entry's `index`, 0 or more, not past the history's length), and answers `{ session,
  unavailable, total, older, entries }`: the `limit` entries before `before` (the end when absent), oldest first, each
  `{ index, speaker, text, turn, at }` with `index` the entry's position in the whole history from 0, `speaker` `user`,
  `octoboard` or `agent`, and `at` `null` when the record gives no time; `older` counts the entries before the page.
  Indices hold only while entries are appended: a compacted Grok session shows only the turns since the compaction and a
  Claude Code rewind can replace entries, so a `total` smaller than an earlier one means the history was rewritten and
  the reader starts again from the latest page. In a running session the last `agent` entry of the turn still open can
  be a progress note, not a final reply. `unavailable: true` (with `total` and `older` 0 and no entries) says the record
  could not be found or read; a session with no conversation answers `unavailable: false` and no entries. It reads what
  the `read_session_history` control request reads, and no tool calls.
- `list_archived_sessions`, for every role, answers `{ sessions, total, older, next }`, the archived sessions of every
  console, console sessions included, whichever session owns them, newest archived first, narrowed by the optional
  `console` (an id, or a name that names one console), `project` (an id in any console, or a name that names one project
  in the caller's console, else in all consoles; more than one is refused; with `console` given, the id or name must be
  one of that console's projects), `owner` (a session id: the sessions that were bound to it when archived) and `kind`
  (`console` or `project`) filters, all of which must match. The optional `limit` (1 to 200, 50 by default) caps how
  many sessions are described, each in full; `total` counts all that match, and `older` how many of them come after the
  page. `next` is a cursor for the page after this one, `null` when `older` is 0. The optional `before` takes the `next`
  of the previous page, unchanged, and returns only the sessions after that position in the order (`ended_at`
  descending, then id), so pages follow until `older` is 0. The cursor is a position, not a session, so it holds after
  the session it was taken from is reopened, archived again or deleted; a `before` that is not a cursor the daemon made
  (a session id, say) is refused, with nothing listed. The optional `yours` (boolean) keeps the sessions that were bound
  to the caller when archived (`true`) or those that were not (`false`), as `list_sessions` does for running ones. A
  `console`, `project` or `owner` that names nothing, a `kind` of any other value, a `limit` out of range, and `kind:
  console` together with a `project` (a console session is in no project) are refused. `list_sessions` takes `console`,
  `project`, `owner`, `kind` and `branch` the same way. The optional `branch` keeps the sessions responsible for the
  local branch of that name, and `total` counts what it keeps. The optional boolean `check_resumable` adds `resumable`
  (as `get_session`'s) to each session listed; it is off by default because it looks through the agents' record
  directories once for each session listed.
- `resume_session` takes `session` (one of the caller's, archived or interrupted), an optional `text` to deliver once it
  runs, and an optional `model` and `effort` to resume it with; they are given as the `model` and `effort` of
  `open_session` are, and become the session's own overrides. They are checked against what the session's agent offers
  under the session's own account, as `list_agent_models` lists it (`invalid_launch_setting` otherwise, with nothing
  relaunched or recorded), and put back if the relaunch fails; a value left out keeps what the session has, and a blank
  one is the agent's own default. The session stays on its agent and account (`switch_session_account` moves it).
  Archived parents that come back with it keep their settings. It also takes `compatibility` to hold or clear session
  switches as `open_session` does; an omitted entry keeps the session's held value. It answers `{ session, account,
  account_name, model, effort, effective_compatibility }`: the account the session is on, as `open_session` names it,
  and the model and effort the relaunch used (the session's own, else its project's or console's; `null` is the agent's
  own default), and the resolved boolean value of every overridable compatibility switch of the session's agent used for
  the relaunch.
- `list_project_changes` and `read_project_diff` are the browse requests of the Git mode (`list_project_changes`,
  `compare_project_branches`, `list_project_commits`, `read_project_change`, `read_project_commit_change`; see "Browsing
  a project"), served by `browse::serve` for a session instead of a window: the path checks, the `git` invocation and
  the rule that nothing is written to the repository are theirs, and each read waits for a read slot and its reservation
  from the same daemon-wide gate as a window's, all of them together held to one connection's share of the retained
  bytes ("Browse budgets"), not a connection's own bounds. They are offered to every role, and read only a project of
  the caller's own console (a project of another console is refused, since `list_projects` lists those without their git
  status); `project` defaults to a project session's own project and is required of a console session.
  `list_project_changes` takes `worktree` (a worktree's path or the branch checked out in it) for the uncommitted
  changes of another worktree, or `branch` with `base` (and `base_remote` for a remote-tracking base) for what the
  branch changed since it forked (with `base` left out it is the target branch recorded for `branch`, as
  `list_session_branches` gives it as `target_branch`; a `branch` with none recorded, or whose recorded target no longer
  exists, and `base_remote` without a `base`, are refused), with `commit` to narrow that to one of its commits, and
  pages its `changes` by `limit` (200, at most 1000) and `offset`. It answers `{ project, view, changes, total, offset,
  next_offset, complete }` plus, for `uncommitted`, `worktree: { path, branch, head }` (`path` and `branch` plain text,
  as `list_session_branches` gives them); for `branch`, `branch`, `base`, `branch_commit`, `base_commit`, `merge_base`,
  `commits: [{ commit, parent, subject, files }]` (at most 100, newest first) and `commits_complete`; for `commit`,
  `commit`, `parent` and `subject`. A change is `{ group?, status, path, old_path?, kind?, outside_project?: { side,
  repository_path }, lines_added, lines_removed }`, `group` only in the uncommitted views. `read_project_diff` takes
  `path`, `old_path`, then `group` (with `worktree`) or `commit` with `parent`, and `offset` and `max_bytes` (32768, at
  most 131072) for the window of the diff it returns; it answers `{ project, path, old_path?, format, text, size_bytes,
  offset, next_offset, truncated, note }`, `format` being `patch`, `file` (an untracked file's whole content), `binary`
  or `none`. A window ends on a line where one lies in it; a patch or file over the browse layer's 4 MiB is refused, not
  cut. `base`, the branch compared with, is the caller's to name or else the recorded target branch, and `branch`,
  `base` and a `worktree` given by branch are plain names (the wire spelling is accepted for a worktree path or branch
  too). `path` and `old_path` keep the wire spelling, so that what a change lists is what the diff takes.
- `list_project_branches` is served with the browse requests `get_project_source` and `list_project_branches` (see
  "Browsing a project"), for a session the way `list_project_changes` is: offered to every role, the caller's own
  console's projects only, `project` defaulting to a project session's own. The two requests run one after the other,
  each admitted on its own by the same gate with its own read slot and reservation. It takes optional `limit` (1 to
  1000, 200 by default) and `offset`, and answers `{ project, branches, total, offset, next_offset, complete,
  upstreams_complete, default_branch }`, the local branches in byte order of their names, each `{ branch, tip, upstream,
  worktree, origin }` (names as plain text): `upstream` is `{ branch, commit }` for the branch the main working copy has
  checked out when it has one, else `null`; `worktree` is `null`, or `{ path, main, holds_project_directory }` for the
  worktree that has the branch checked out; `origin` is `null`, or the record the Git mode's `origin` is made from — the
  branch's responsible session, even one that no longer exists — as `{ session, title, session_state, since,
  target_branch, fork_point }`: `title` is the session's title when it became responsible, `session_state` is `live`,
  `interrupted`, `archived` or `gone` (no record of the session is left), `since` the milliseconds since the epoch of
  its creation or transfer, `target_branch` the local branch it was created from (`null` when from something that is
  none) and `fork_point` the commit it was created at. `default_branch` is the reply's `default_branch` as `{ branch,
  commit }`, given only when the main working copy's branch has no `upstream` and the daemon found the remote's default
  branch, `null` otherwise. The records are those the listing has just reconciled. It does not extend
  `transfer_branches`, which still moves only the branches of sessions that exist.
- `list_session_branches` takes an optional `session` (any session, defaulting to the caller) and answers `{ session,
  branches }`, each branch `{ branch, project, worktree, worktree_status, uncommitted_changes, target_branch,
  fork_point, responsible_since, archive }`: `worktree_status` is `checked_out`, `gone`, `none` or `unknown` (`git`
  could not be run or the worktrees could not be listed), `worktree` the path when there is one, and
  `uncommitted_changes` a boolean for a checked-out worktree and `null` otherwise, also when that worktree's changes
  could not be read. It runs `git` for the worktrees only when the session is responsible for a branch, and answers an
  empty list for a console session. The branches it lists are the ones `transfer_branches` and the `branches` of
  `open_session` and `request_session` need the caller to be responsible for, and the ones archiving the session would
  try to remove along with their worktrees. `target_branch` is the local branch the branch was created from, the one to
  merge it into, `null` when it was created from something that is none; `fork_point` the commit it was created at;
  `responsible_since` the milliseconds since the epoch at which the session became responsible, by creating it or by a
  transfer. `archive` is what an agent's own archive of the session would do with the branch, from the same judgement as
  `inspect_session_branches` but for what forces nothing: `{ removed, branch, worktree }`, `removed` whether the
  branch and its worktree both go, and `branch` and `worktree` (`worktree` is `null` when no linked worktree has the
  branch: the main working copy is
  never removed, so a branch checked out there has `worktree_status` `checked_out` and a `null` `archive.worktree`) each
  `{ state, reason }`, `state` one of `removable`, `uncommitted_changes`, `submodules`, `unmerged`, `checked_out`,
  `locked`, `project_folder` and `failed` and `reason` in prose; everything but `removable` stays, since an agent's
  archive never forces. An unmerged branch that a worktree `git worktree remove` keeps unless forced has checked out
  stays `checked_out` with it, where `inspect_session_branches` lists it as `unmerged`, to be forced along with that
  worktree. `archive` is `null` when it could not be judged. The judgement is a second look at the
  repository's worktrees, made only when the session is responsible for a branch. `transfer_branches` reports each
  branch it moved in the worktree part of that shape, without `project`, the origin fields and `archive`.

## Names

Requests, replies, events and MCP tools are named by one set of rules, so that a client can guess a name and a name
says what the operation does.

1. **One name per operation.** An MCP tool that runs the same coordinator function as a control request carries the
   control request's name exactly (`open_session`, `resume_session`, `handoff_session`, `archive_session`, …), even when
   the tool reaches only the caller's own sessions or its own project. A tool whose operation differs — whether a
   message the session cannot take now is queued or refused, whether it is marked as information from a named sender,
   whether the parent is sent a copy — gets a name of its own: `instruct_session` (an owner writing into a session it
   owns, the text as given, queued while the session waits for the user) and `inform_session` (any other session telling
   a session that is not archived something, marked as information from the sender and copied to the receiver's parent
   when that is not the sender) both write into a session, as the control request `send_message` does for the user (the
   text as given, refused while the session waits for the user), and none of the three shares a name. No tool reuses a
   control request's name for a different operation.
2. **Verbs.**
   - `create_X`: the daemon makes a new record and the resource behind it (`create_console`, `create_account`,
     `create_shell_terminal`). `add_X`: registers something that already exists outside the daemon (`add_project`, a
     directory or a clone of a remote; `add_agent`, an installed CLI).
   - `delete_X`: the record is gone for good (`delete_project`, `delete_session`, `delete_pages`). `remove_X`: an entry
     leaves a list the user curates (`remove_agent`, `remove_trusted_directory`).
   - `update_X`: several fields of one record, each tri-state. `set_X_Y`: one field (`set_session_pinned`,
     `set_account_disabled`).
   - `get_X`: one record. `list_Xs`: a collection, always with its plural noun (`list_sessions`,
     `list_archived_sessions`, `list_session_branches`). `read_X`: a body (history, a file, a diff, a change).
     `inspect_X`: a dry run of an action that changes nothing (`inspect_session_branches`, `inspect_project_removal`,
     `inspect_configuration`).
   - The session lifecycle uses the product's verbs: `open`, `resume`, `archive`, `interrupt`, `release`, `rename`,
     `handoff` (one word, as everywhere in the product), `transfer` (moving a thing's attachment from one session to
     another: a session's parent in `transfer_session`, a branch's responsible session in `transfer_branches`, a
     process tree's holder in `transfer_processes`), `switch` (an account) and `request` (asking the user).
   - `subscribe_X`: the connection starts following something that changes, and is sent its changes as events until
     `unsubscribe_X` or until it ends (`subscribe_session_conversation`).
   - `probe_X`, `detect_X`, `locate_X`: look something up outside the store.
3. **Fields.** What a request acts on is `console`, `project` or `session`; placement under another record is
   `console_id` or `project_id`. No request field is named `id`, which is the request's own correlation id. Instants are
   `*_at`, in milliseconds since the epoch. An absent boolean is false unless the field's own row says it defaults to
   true; an absent optional field leaves the value alone in an update and takes the default in a create.
4. **Replies** are named in the past tense or as the noun of what they carry (`session_opened`, `processes_listed`,
   `dir_listing`).

A few requests older than these rules keep their names and fields: `list_dir` and `list_project_dir` (singular, against
`list_Xs`) and the `session_id` and `project_id` fields of `list_processes` (against `session` and `project`). New names
follow the rules.
