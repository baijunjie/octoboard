# Daemon structure (`apps/daemon/`)

`octoboardd`: a headless Rust binary (edition 2021) that plays two roles in one process. The host role owns PTYs, agent
processes and the shell terminals of projects and workspaces and works on the machine's files and repositories; the coordinator role stores
workspaces, projects, sessions, report pages and agent accounts in SQLite, routes requests to the host role and carries
the stored configuration between devices. Every client reaches it only through the WebSocket/HTTP protocol specified in
[`PROTOCOL.md`](../../apps/daemon/PROTOCOL.md); the product behavior is described in the product docs, not here.

Paths in this doc that do not start with `apps/` or `packages/` are relative to `apps/daemon/`.

Stack (`apps/daemon/Cargo.toml`): tokio, axum 0.7 (HTTP and WebSocket), rusqlite with bundled SQLite, `portable-pty` and
`alacritty_terminal` (PTYs and the parsed screen), `rmcp` (the MCP server), clap (CLI modes), `notify` (repository ref
watching), `jiff` (a scheduled task's next run in the machine's local time zone, `src/coordinator/scheduled_tasks/next_run.rs`), ripgrep's libraries `ignore`, `globset` and `grep-*` (the project content search in `src/browse/content_search/`), `ureq` (the daemon's only outbound HTTP client: `src/http_client.rs` for a short text answer, which the npm registry lookup in `src/agents/cli/latest.rs` and the OpenCode Go usage reading in `src/adapter/opencode/quota.rs` use, and the server form's release manifest and archive in `src/self_update/fetch.rs`),
serde. The crate is a member of the root Cargo workspace beside the desktop shell's Tauri crate.

## Entry points

`src/main.rs` hands a named CLI mode to `cli::run`; otherwise it takes the instance lock, binds `127.0.0.1` (on the
top-level `--port` when given, else on an OS-assigned port, which is what the desktop shell starts; or serves the
listener a predecessor handed over, named by the hidden `--listen-fd`, which `main()` takes over through
`platform::listener_handover::adopt` before anything else opens a descriptor and `adopt_or_bind` falls back from to
binding the port), binds the browser socket `browser.sock` in the data directory (`browser::socket::bind`) when there is
no `--parent-pid`, the build embeds the UI and the host has such sockets (`browser::socket::AVAILABLE`), opens the
store, generates the per-launch key (or reads the one its predecessor hands it on stdin, `--key-stdin`, with the
predecessor's identity on the line after it), reads or makes, when it serves the browser, the owner key that outlives
the launch (`owner_key::OwnerKey::start`, the owner-only `owner.key` in the data directory, accepted besides the launch
key on the browser's way in alone), loads the screens a planned stop saved (`state::restart_screens`, kept until each is
consumed), the messages it left queued (`messaging::restart_outbox`, deleted as read) and the background work each
session's agent had left running (`state::background_store`, loaded before the adoption and pruned after it to the
sessions adopted or claimed), adopts what the holders kept running (`coordinator::adopt`), keeps claimed what a holder
it cannot link to yet runs (`coordinator::unlinked`), marks the other sessions interrupted, clears the run directory but
for the adopted and claimed sessions' scratch directories, writes the owner-only key record (`daemon.key`) and then the
owner record beside the lock (`owner_record::Owner`, the pid identity, the port, whether it follows an application,
whether a service manager starts its successor, the systemd unit it then runs as, which daemon it took over from
(`Owner::predecessor`) and, as the `owner-key` token, whether it holds an owner key, with, as `browser-port=<port>`, the
loopback port the desktop application's daemon on Windows and macOS, and the server form's once browser access is on, takes it at; no key is in it), prints the handshake line (port
and key) and runs the server, beside the browser socket's when it has one, and, in a daemon that follows the
application, the way in remote access opened (`RemoteAccess::begin` applies the stored setting before the owner record
is written, `RemoteAccess::serve_clients` serves what it opened once the daemon serves its other clients), or, in a
server-form daemon that serves the browser, the browser port its setting asks for (`RemoteAccess::begin_server`, the
same two steps), until a stop
is asked for (`state::StopKind`). An ordinary stop ends every session: the `shutdown` control request, `POST /shutdown`
(`src/server/callbacks.rs`), a termination signal or the application's pid going away after the application wrote a
`quit` line to the daemon's stdin (`state::application_note`); the pid going away with no such line is a planned stop.
An ordinary stop asked for while a planned stop runs escalates it: the handover stops where it stands and everything is
ended, the holders already handed over or parted from included, and a planned stop asked for after the application's
quit line is ordinary. Every start, with or without `--parent-pid`, reconciles the application's quit record
(`holder::quit_targets`, the `application-quit` file, `paths::application_quit_record`, written by every quit that may
have left holders) under the instance lock before it adopts anything, and follows an ordinary stop for the holders it
names: it ends what they run instead of adopting it (`Holders::end_quit_targets`). A holder of a graphical login
session earlier than the daemon's own is ended in the same way, with or without a record. The endings of both run off the
start and are awaited for up to `ENDINGS_WAIT`, 4 s, so that the startup line the application waits for still comes in
time (`wait_for_endings` in `main.rs`, `Holders::wait_endings`); the rules are in
[`src/holder/`](../../apps/daemon/src/holder/README.md). A planned stop hands every terminal over to its holder with its
screen saved and ends nothing (`coordinator::planned_stop`, behind the barrier of `state::handover_barrier`): the
`planned_stop` control request and `POST /planned-stop`; a planned restart, `POST /restart` or the host's restart
request (`SIGUSR1`, which `restart` sends to a daemon whose key is not recorded), also brings the successor up, on the
same port where the daemon starts it itself (a service manager's successor binds its own): started by `main` (`self_update::start_successor`, which is handed `cli::start_successor` as its start, so
that `self_update` names nothing of the entry layer, and, for a server-form daemon whose update does not start, goes
back to the build that ran, and where the first start fails and nothing is put back starts the same file once more with
no listener handed over; from the installation entry point `cli::launch_path` in `src/cli/installation.rs`, its final
symlink left unresolved), with the same key, which is kept only in that case, or, under a systemd service (the
environment shows the daemon to be the unit's main process, or `--service-managed` says so), by the unit on the daemon's
exit status 75, when the successor makes a new key. A daemon that follows no application keeps a duplicate of its
listener for the run (`platform::listener_handover::Kept::of`); at a planned restart with a successor it starts itself,
`run_daemon` keeps the port bound, has `turn_away` accept and reset every new connection until right before the
successor is started, then passes the kept listener down the chain above, to be handed to the successor as descriptor 3
with `--listen-fd 3`; every other stop lets the port go as soon as it stops serving. A user runs the modes `start` (on
the port of `--port`, else one the system assigns, which the line it reports names; the browser port's default is
`defaultBrowserPort` of `config/app.json`, which `build.rs` passes in as `OCTOBOARD_DEFAULT_BROWSER_PORT`), `stop`, `restart`, `status` and `address` to keep a daemon in the background and to
find it (`src/cli/background.rs` for the first four, `src/cli/address.rs` for `address`; `start` runs the daemon as a
background process of its own, `stop`, `restart`, `status` and `address` find it through `instance_lock::is_running` and
the owner record, `owner_record::Owner`, waiting through a planned restart caught half-way with the handover note the
restarting daemon leaves (`Owner::note_handover`) and, for a service-managed daemon that has ended, by asking systemd
about the unit its record names (`platform::proc::unit_state`, which `src/cli/succession.rs` and `src/cli/background.rs`
ask) rather than waiting a fixed time; `stop` and `restart` tell the daemon that takes over by the predecessor it
records, which is the identity of the daemon it took over from (handed to it on stdin by a daemon that starts its
successor itself, copied from the note or the record left by the daemon before it in a service), falling back to
comparing the keys where it does not say; `address` prints the browser address with the owner key when the record says
the daemon holds one and `owner.key` has it, which outlives the daemon, else with the launch key, which it reads from
the key record only the daemon's own user can open, and notes on stderr what a browser needs (`address_notes` in
`src/cli/address.rs`: whether the daemon accepts the key, the SSH forward command; `no_browser_note` where none is
served); `address --rotate` replaces the owner key first, through the running daemon (`POST /owner-key/rotate`) or, with
none running, in `owner.key` (`owner_key::replace_in`), and prints the new address; where the host has no signal to stop
a daemon by (Windows), `stop` asks it over loopback instead, and `restart` asks over loopback on every host wherever the
key is recorded, so that a refusal comes back with its reason, with the key the key record (`daemon.key`) holds; the
loopback request is `request_over_loopback` in `src/cli/background.rs`, which `address --rotate` uses too); `browser`
(`src/cli/browser.rs`) changes and reports browser access by sending the running daemon the requests Settings sends, over
a control connection opened with the launch key (`src/cli/control.rs`). `direct` (`src/cli/direct/`) uses the same
control socket helper for Direct connection status, enablement, pairing and revocation. Its `client.rs` checks the
generation and capability and reads correlated replies. Its `pairing.rs` keeps interactive comparisons on the
issuing connection and takes scripted decisions over private stdin. Both `direct pair` and `connection` render
terminal QR codes with `src/cli/connection.rs`'s `qr_lines`.
`mcp` management subcommands (`src/cli/external_mcp.rs`) use the same launch-key control connection to manage
the loopback endpoint and its tokens through private requests. Its off action also stops the internet endpoint.
`mcp device prepare`, `prove` and `install` confirm local launch authority on that connection before delegating to
`src/mcp/external/enrollment.rs` under the daemon user. Both `mcp` management and `direct` locate the running daemon
through `find_for_access` in `src/cli/succession.rs`.
`stop` first asks the running daemon what a stop would interrupt
(`POST /stop-check`, answered by `coordinator/stop_check.rs`, which counts what the application's quit confirmation
counts and mirrors the UI's `quitHolders`; the asking and the refusal's wording are `src/cli/stop_guard.rs`) and refuses
without `--force`; the desktop application's own copy of `octoboardd` (macOS) starts and quits the application instead of
a daemon of its own, in `src/cli/application.rs` over `platform/application/` (launching the bundle through `open`,
finding the application as the daemon's parent and asking it to quit with `SIGUSR1`, `platform::proc::request_application_quit`).
`uninstall [--yes] [--force] [--keep-changes] [--dry-run]` (`src/cli/uninstall.rs`) removes the server form's installation
from the machine it is on, fetching nothing; it is refused for the desktop application's own daemon and where `update`
does not apply (a build the install script did not install), each in its own words (`AskedOf::refusal`). It first checks
everything that could stop it half way (the systemd user unit, with its drop-ins applied, runs this executable; the files,
the unit and its drop-ins are the running user's and their directories writable; a daemon that runs runs one of the
installation's files, told by `platform::proc::image_of`, and `stop`'s check, `stop_guard::refused`, would not refuse its
stop), then runs the
clean-up (`src/cli/cleanup.rs`, an internal module, no command of its own), then stops the daemon as `stop` does (refused
the same way without `--force`), then removes the unit, lingering where the install's note says it turned it on and no
other enabled unit of the user's needs it, and the files with the executable last; nothing is removed where a step cannot
be done, and `--keep-changes` skips the clean-up. The clean-up asks what the daemon's features have in effect outside
Octoboard's own directories, of the running daemon (found as `stop` finds it, through the owner record) on the loopback
routes `POST /system-changes` and `POST /system-changes/clear` (`src/server/system_changes.rs`) with the launch key from
that record, or, with none running, reads it from the store under the instance lock (`instance_lock::hold`), or for
`--dry-run` as it is, without the lock (`Store::open_unchanged`); clearing is
only ever done through a daemon started for it: where something is in effect `uninstall` stops an ordinary daemon
that runs, then starts one with `background::start_for_clean_up`, by itself and never through the unit, and where the
clean-up leaves something starts the ordinary one again as it ran (`Ran`: `systemctl --user start` for an active unit,
else `background::start_again`): a daemon started with `--clean-up-run`, an
option the help does not list, which the desktop application's Windows uninstaller starts its bundled daemon with as
well. Such a daemon leaves out the work `state::StartWork` lists (`src/state/clean_up_run.rs`, the one place that says
what a clean-up run does and does not do; `main.rs`, `coordinator/resume_on_start.rs`,
`coordinator/account_sharing.rs` and `messaging/restart_outbox.rs` ask it with `AppState::does`), launches no agent
(`AppState::admit_launch`, asked before anything is done for a launch, at the claim of one, `open`'s `begin_open`,
`restart::run` and a model change, and again by `coordinator::launch::start_process`, which every launch goes
through), says what
it is in its owner record (`Owner::clean_up_run`, the token `clean-up-run`, which `status`, `start` and `restart`
read), refuses a planned restart (`RestartRefusal::CleanUpRun`) and, started by `uninstall`, follows that command's
process by its pid and start time (`--follow-process`, hidden; `AppState::follow_process`) and makes a planned stop
once it is gone; where its ordinary stop is refused, `uninstall` has it make that planned stop itself
(`background::hand_back`); `cleanup.rs` also holds the texts that name
each item and each result. `uninstall.rs` reaches the daemon, `systemctl` and `loginctl` through the `Host` trait and
the paths through `Installation`, so its tests inject them. No client connection and no MCP tool reaches it.
The CLI modes other processes start are `hook`, `channel`, `git-ref`, `gate-hook`, `guard-hook`, `status-line`,
`agent-helper`, `mcp --session …`, `connector` and `holder`. `src/cli/mod.rs` dispatches both groups of modes and
parses the session MCP arguments as `StdioBridge`. The code for the modes started by other processes is in
`src/cli/hook.rs` (`hook`), `src/adapter/helper.rs` and a provider's `AgentProvider::run_helper` (`agent-helper`),
`src/cli/channel.rs` (`channel`), a provider's `StatusLine` (`status-line`; `src/cli/mod.rs` only finds the provider's
and hands over, Claude Code's is `src/adapter/claude/status_line.rs`), `src/session_git_hooks/` (`git-ref`, `gate-hook`),
`src/cross_project_guard/hook.rs` (`guard-hook`, its `--fired-by` check `src/cli/hook.rs`'s), `src/mcp/stdio.rs` (`mcp`) and `src/mcp/connector_bridge.rs` (`connector`); `holder` is `src/cli/holder.rs`, which
runs `holder::server::run`. The routes are in `src/server/`. Each mode takes the running daemon's port (`--port`) and
the launch key, which is in no process's arguments, since every user of the machine can list those: `hook`,
`status-line`, `mcp` and `connector` are given the owner-only file that holds it (`--key-file`, written by `src/key_file.rs` into the
session's scratch directory), and `git-ref` and `gate-hook` read it from the file that the
`OCTOBOARD_DAEMON_CREDENTIAL_PATH` variable of the project session's agent environment names. Those two alone take
`--port` as optional and, where the launch's route is gone (no port, no usable key file, a refused key, nothing
listening), call the daemon its owner record names with its recorded key (`src/session_git_hooks/route.rs`, over
`owner_record::Owner::recorded_in`, with the data directory passed in from `src/cli/mod.rs`). `guard-hook` and
`agent-helper` call no daemon and take neither of them: `guard-hook` reads only the list file that the launch wrote
(`--list`), and `agent-helper` only its own arguments, stdin and any file of the launch's that those arguments name:

- `hook` — posts an agent's hook payload from stdin to `POST /hook/:session/:launch` (earlier scripts use `POST /hook/:session`); its optional `--event <name>` goes along as
  the route's optional `event` query parameter, the name of the event for a payload that names none (a name in the
  payload wins). The route queues it beside the body (`hooks/queue.rs`), and a holder relays it in the `Relay` frame's
  `event`; a holder of an earlier build drops it. Its optional `--fired-by <mark>` (`adapter::hook_command_fired_by`)
  makes it read the payload and then post it only when the process that fired the hook, the nearest ancestor that is
  not a shell wrapping the hook command, has the mark on its command line: the command lines come from
  `platform::proc_table` (`parent_of`, `argv`), so the check starts no process, and whatever cannot be told posts.
  After reporting a prompt submission, `src/cli/hook.rs` can query `POST /prompt-context/:session/:launch` for
  unanswered questions. The helper checks the submitted text locally and uses the provider's
  `HookInterpreter::prompt_context` to format the reminder for stdout (`src/adapter/codex/hooks.rs` for Codex).
- `git-ref` — posts created branches and moved refs a session's `reference-transaction` hook saw.
- `gate-hook` — run by a session's `reference-transaction` and `pre-push` dispatchers: asks the daemon whether the
  revert gate applies and whether the repository belongs to another registered project, runs the gate in-process, and
  exits with its status (3 rejects).
- `guard-hook` — the synchronous `PreToolUse` command of a project session launched with the setting that keeps sessions
  to their own project on: decides a file-edit tool call from the launch's list alone and prints a `deny` decision for a
  path inside another registered project. Its optional `--fired-by <mark>` (`adapter::hooks::guard_command_fired_by`)
  decides only where the process that fired the hook has the mark, as `hook`'s does, the wrapping shells told by the
  list's path; otherwise it prints nothing.
- `agent-helper` — a provider's helper (`--provider <id> --helper <name> -- <args>`), a command its launch names for the
  agent to run where the agent takes a command: a POSIX shell line the agent runs through its own shell, as it runs the
  status hooks' command (`adapter::helper_command`; Antigravity CLI's title command), or a script holding it, for an
  agent that takes a command as a script's path (`adapter::write_helper_script`; Codex's context hooks). It reads what
  the agent writes on stdin and prints what the agent reads, through `AgentProvider::run_helper`; an unknown provider
  or helper prints nothing, and whatever of stdin the helper did not read is drained after either. It calls no daemon
  and starts no runtime.
- `status-line` — the status line a provider that declares `Capabilities::status_line` injects (`--provider <id>`):
  posts the context window to `POST /context-window/:session` and runs the user's own status line with the same input.
- `mcp --session …` — the MCP server each adapter registers for a session: speaks MCP on stdin/stdout and forwards tool calls to
  `POST /mcp/:token`; on answering its first `tools/list` it posts `{"listed": true}` there too, which the route
  (`server::callbacks::mcp`) takes as no call and notes with `AppState::note_mcp_tools_listed`.
- `connector` — the stdio server a launch gives a session in place of a connector's remote server that signs in with OAuth
  (`--id` the connector's package, `--token` the session's MCP token): it holds no state and posts each JSON-RPC line the
  agent writes to `POST /connector/:token/:id`, which forwards it to the server with Octoboard's sign-in and answers with the
  lines to write back; the agent never holds the token. Not meant to be run by hand.
- `holder` — a process the daemon starts (`--holder-id`, `--registry-dir`), which runs the daemon's terminals; see
  [`src/holder/`](../../apps/daemon/src/holder/README.md). Unlike the others it is called by the daemon, not the other way round, and it
  is started detached (`platform::proc::start_detached`), or under a systemd user manager as a user unit of its own
  (`platform::proc::start_in_user_unit`), so that it outlives the daemon.

## Directory map

`src/` has one directory per domain, plus a few helpers at its root: `blocking_pass/` (the width of a pass of blocking
per-entity work, `each_blocking` for an async caller, `blocking_pass/within.rs`'s `within_deadline` for a caller with no
runtime, and, in `blocking_pass/stalled.rs`, `StalledPasses`, the blocking work that outran its deadline and whose
thread is still running), `browser/` (the browser's way in, served by the server form, with a port besides while browser access is on, and by the
desktop application's daemon while remote access is on: `mod.rs` has the one accept loop for every such listener,
`serve_on` with its `Accept` listeners and `ServeTask`, and `serve_on_port`, whose listener is closed as its task is
dropped so the port is free again at once. Both attach `WayClosed`, which identifies the listener to the admission
guard and tells its connections when it closes. The browser's key check is `key_check_over` and its URL comes from
`browser_address`; `socket.rs` the owner-only Unix
socket `browser.sock` in the data directory, which `bind` listens on once the directory and its ancestors are found
private, `key_accepted` asks and `AVAILABLE` says whether the host has; `port.rs` the loopback port Windows serves the
browser at instead, macOS and the server form beside the socket, `USED`, `bind`, `in_use` and `key_accepted`; `forward.rs` the `ssh -L` command a browser's machine
forwards either with, the login being the daemon's account, and `shell_quoted`), `connection_details.rs` (the connection
details another device reaches the daemon with over SSH: the SSH host, port and user, the host key's fingerprint and the
path of `octoboardd`, as an `octoboard+ssh://` line and a QR code of it, which `octoboardd connection` prints and the
desktop application's daemon gives its Access section while serving. `suggested_ssh_port` uses the platform's SSH
listener probe, then a port from the main `sshd_config`, then the default), `git_workflow.rs` (the one place the
application-wide git workflow values and a project's overrides are combined: `effective`; the settings types are in
`protocol/`), `host_tools.rs` (`HostTools`, the seam tests substitute stand-ins behind, `git` among them: the one place
a project's git gets the user's `git`, handed out by pace with `Tools::git_for`, which `isolated_git` and
`isolated_git_per_request` give browse reads), `http_client.rs` (the outbound HTTPS requests: one GET of a short text answer, `Get` and `Reply`, and `exchange`, a request whose answer the caller reads itself, which a connector's OAuth sign-in and forwarding use; both through the shell environment's proxy, bounded in time and size, refusing `http://` (and `Get` optionally redirects); the self-updater keeps its own fetcher for the release download), `instance_lock.rs` (one daemon per data directory, which it creates
private, whether one runs, and `hold`, the lock a command takes to read the store while none runs), `interface_language.rs` (the languages the interface is offered in, mirroring the UI's
`i18n/languages.ts`), `key_file.rs` (a session's owner-only key file in its scratch directory: its path, `write` and
`read`), `log_file.rs` (the rotated `daemon.log`, and a holder's own `holder-<id>.log`), `loopback.rs` (the std-only
HTTP client to a loopback address, the daemon's or a holder's, that the CLI modes, the git hook modes and the MCP stdio
bridge call with; it names the statuses a holder answers a waiting helper with when it has no daemon or lost it),
`owner_key.rs` (`OwnerKey`, the owner key of a daemon that serves the browser: `owner.key` in the data directory, a
second key accepted besides the launch key on the browser's way in only (the owner socket, the browser port where one
is open, and on Windows the owner pipe), kept across launches until rotated, and never written to `daemon.key`, a helper's key file or
a holder's record or handed to anything the daemon starts; `admit` gives a connection the key admitted a `Revocation`
that resolves when a rotation moves the key on; `read_in` and `replace_in` are what the `address` mode uses),
`owner_record.rs` (the owner record beside the lock, which finds the running daemon and says whether it follows an
application, whether a service manager starts its successor, which systemd unit it runs as, which daemon it took over
from (`Predecessor`), whether it holds an owner key and, where it serves a browser port, at which (`browser-port=`), and the
owner-only key record, `daemon.key`, which four things read: `address`; `stop` and `restart` on every host, to recognise
a successor by its key where its record does not name its predecessor; `stop` on Windows and `restart` on every host,
which ask over loopback; and the git hook modes' fallback; the `_in` reads take the data directory from their caller),
`request_body.rs` (the layers that read a request's body before anything answers, the daemon's listener and the holders' alike: a refused request's is read and thrown away, only an admitted one's is held, up to a limit of 2 MiB), `request_guard.rs` (the Origin/Host rules, the key compare and the key generator that the daemon's guard and the
holders' helper routes and secret share), `paths.rs` (where Octoboard keeps its files under the data directory, `secrets_path` and `secrets_path_in` the secrets file among them; `registered_writes.json` beside it names the files that may write),
`sign_in_callback.rs` (the loopback callback of a sign-in whose browser may run on another computer, shared by an account's login and a connector's OAuth sign-in and told which one by neither: `loopback_callback_in` reads the loopback address a sign-in page names in one of its query parameters into the `LoopbackCallback` of `protocol/accounts.rs`, and `submit`, with `no_callback` for a sign-in that waits on none, replays a pasted callback address once at that callback on the daemon's own loopback, only the query taken from the pasted address), `text.rs` (`trimmed_or_none`, free text as stored, `without_paste_wrapper`, a prompt with the wrapper an agent puts
around a paste taken off, and `percent_encode`, `percent_encode_unprintable` and `percent_decode`, the percent-coding of a value that goes into or comes out of a URI; `text/escapes.rs`, a program's output without its escape sequences), `time.rs` (the clock, `now_millis`, `now_micros` and `now_secs`, and the RFC 3339, compact
and readable timestamps) and `wire_path.rs` (`RelPath`, the canonical wire form of a path or branch name, made and
validated through `platform::names`, with no OS token of its own; whether this host can name it is asked only where it
meets the disk, by `RelPath::host_path`, which gives `None` for a path it cannot). `build.rs` passes `repositoryUrl` and
`websiteUrl` of `config/app.json` in as `OCTOBOARD_REPOSITORY_URL` (where the releases and their manifests are) and
`OCTOBOARD_WEBSITE_URL` (which serves `install.sh`), and links `octoboardd.exe.manifest` (the long-path-aware and
`asInvoker` declaration, the binary's whole manifest) into the Windows MSVC binary as its manifest resource: it writes
the file into a compiled resource file (`$OUT_DIR/octoboardd-manifest.res`) and passes that to the linker as an input
with `/MANIFEST:NO`, which `link.exe` and `lld-link` both take without `mt.exe`, libxml2 or a resource compiler, so
`cargo xwin` can cross-link the exe. With the cargo feature `embedded-ui`, `build.rs` also writes the file table of the
UI build in `packages/ui/dist` (`$OUT_DIR/embedded_ui.rs`, `include_bytes!` of every file, gzip-compressed there) that
`src/server/ui.rs` serves; the desktop sidecar's release is built with the feature too, and without it the table is empty; it refuses to build with the feature when
there is no UI build or when `VITE_DAEMON_KEY` or `VITE_DAEMON_PORT` is set. `apps/daemon/package.json` makes the daemon
the pnpm package `@octoboard/daemon`, only to run that cargo build after the UI's (`build` script, a dependency on
`@octoboard/ui`); it has no test script. Test-only files (`tests.rs`, `*_tests.rs`, `test_support/` and
`store/test_support.rs`, `session/test_support.rs` and the `layering_tests/` directory) sit beside the code they test, and `apps/daemon/testdata/`
holds the captured agent screens and records tests replay, `testdata/restart_impact_cases.json`, the cases of what a
restart would interrupt that the restart check's test and the UI's `useAppExit.test.ts` both run, `testdata/quit_holders_cases.json`, the quit-holder
rule that the stop check (`coordinator/stop_check.rs`) and the UI's quit confirmation both run the same way, `testdata/transfer_scope_cases.json`, the level rule for transferring a queued message that `in_transfer_scope` (`coordinator/composer.rs`, run by `coordinator/composer/tests.rs`) and the UI's `transferableBetween` (`src/sessions/order.test.ts`) both run,
`testdata/opening_account_cases.json`, the agent and account a new session that names no account takes, which the daemon's choice (`coordinator/account_choice_tests.rs`), the UI's `openingAccountCases.test.ts` and the iOS app's `OpeningAccountCasesTests.swift` all run (and `scripts/verify` registers as an input of those UI and iOS tests),
`testdata/session_title_cases.json`, the cases for displaying session names shared by the tests of `AppState::display_title` (`state/titles.rs`) and the UI's `sessionTitleParts` (`src/sessions/sessionLabel.test.ts`),
`testdata/model_family_cases.json`, which texts name a family of a model provider, which `model_family_of` (`providers/mod.rs`) and the UI's `modelFamilyCases.test.ts` both run (and `scripts/verify` registers as an input of that UI test), `testdata/connector_field_cases.json`, which texts a connector's name, an environment variable's or header's name and a remote server's URL are accepted as, which `coordinator/extensions/connectors/tests.rs`, the desktop window's connector editor's `connectorFieldCases.test.ts` and the iOS app's `ConnectorFieldCasesTests.swift` all run (and `scripts/verify` registers as an input of those UI and iOS tests),
`testdata/system_changes_wire.json`, the bodies of the clean-up's two local routes that the daemon's `coordinator/system_changes/wire.rs` serializes into and the desktop shell's `system_changes/daemon.rs` reads, `testdata/shell_contract.json`, the clean-up run's option and the instance lock's exit status that the desktop shell's `sidecar/mod.rs` holds to the daemon's, `testdata/docs_uninstall_command.json`, the `octoboardd uninstall` options and confirmation word that `apps/docs/src/commands.test.ts` holds the documentation site to, `testdata/docs_short_options.json`, the one-letter options (and their long forms) that the same docs test holds the site's `shortOptions` to and the daemon's `cli/mod.rs` holds to the CLI, `testdata/session_account_cases.json`, how a session's account is named in a restart check's answer, which `ImpactSession::of` (`coordinator/handover_check.rs`) and the UI's `sessionLabel.test.ts` both run (and `scripts/verify` registers as an input of that UI test), and
`testdata/self_update/`, a signed test archive and its test key for the self-update's tests. `apps/daemon/dist/` holds hand-written distribution files, not build output
(`dist/systemd/octoboardd.service`, an example systemd user unit for running the daemon in the background on Linux,
which the Linux release archive ships and the website's `install.sh` installs with `--service`).

### Wire and server

[`packages/direct`](../../packages/direct/README.md) owns peer authentication, discovery and QUIC.
`src/coordinator/direct/host/` owns registration, invitation decisions, session lifetime and cleanup.
Its [`local.rs`](../../apps/daemon/src/coordinator/direct/host/local.rs) runs the computer's DNS-SD listener and hands
local introductions to the matching room worker in `rooms.rs`.
`src/server/direct/` supplies the control credential check and the restricted router for paired
control, terminal and loopback upgrades. `src/authority.rs` validates loopback targets. The forward in
`src/server/direct/loopback.rs` tracks the paired connection's admission and checks
`RemoteAccess::serves_browser_on` in `src/coordinator/remote_access/mod.rs` to exclude the bound browser listener.
`src/store/direct.rs` persists the roster. Each row binds to a protected record in
`src/coordinator/direct/host/keys.rs`. The request's `AppState` shares the daemon but carries the live grant into SQLite
commit checks, including work sent to a blocking thread.
Revocation cancels the grant under the roster lock before waiting for durable deletion.
The roster's `write_roster` helper in `src/coordinator/direct/host/mod.rs` uses the daemon's store. Request handlers
revalidate the caller under the roster lock. The same module matches the authenticated device ID against roster rows
to mark `DirectDevice.current` and guard revocation. `rename_direct` in `src/store/direct.rs` writes the device profile.

`src/server/access.rs` sets the connection's principal from the admitted credential and listener. Paired streams
get their principal and device ID from `src/server/direct/streams.rs`. `src/protocol/requests.rs` assigns control
rights and `src/authority.rs` checks them against that principal. The control writer in `src/server/control/mod.rs`
sets `host.access_via` per connection and filters owner-key addresses from access updates to paired clients.

- `src/server/` — the router of `PROTOCOL.md`, built twice by `mod.rs`: `router` for the loopback TCP port (the launch
  key alone, and no UI on a host with browser sockets) and `browser_router` for the browser's way in (the browser
  socket, the browser port where one is served, and on Windows the owner pipe: the launch key or the owner key, and the
  embedded UI);
  `control/` the control socket (`mod.rs` the connection. `build_snapshot` puts the initial and lag recovery snapshots
  on a blocking thread for system reads such as the SSH listener probe. The control socket handles its own requests
  in frame order. `uploads.rs` serves the upload requests of both families, a pasted image's and an
  attached file's, each with the connection's own `session::upload::Uploads` of its family,
  the browse reads with `browse::lane::Lane`, `read_reply_part` and a request's `part_bytes` included, and the three
  conversation requests, handed to the connection's own worker in `coordinator/conversation_feed.rs`; all are picked
  out by their `type` before the ordinary request path, and the coordinator's arms for those forms only refuse.
  `publish_client_dialog` and `withdraw_client_dialog` are handled in frame order, and a connection's end drops the
  dialogs it published),
  `terminal.rs` the terminal socket (a per-connection `Registration` settles the
  attach's precedence at its deadline in a task of its own and lets the client go however the connection ends; for a
  held terminal, a call that may resize it runs on a blocking thread), `callbacks.rs` the hook, prompt-context, git-ref, revert-gate,
  context-window, MCP and connector (`POST /connector/:token/:id`) routes, `access.rs` the Host/Origin/key guard, one `Access` per listener (the rules are
  `request_guard.rs`'s; the key is the daemon's launch key, and on the browser's way in also its owner key,
  `AppState::owner_key`; it lets a GET or HEAD that names an embedded UI file its listener serves through without the
  key, and marks every admitted request with an `Admission` that `control/mod.rs` and `terminal.rs` watch to close a
  connection the owner key admitted once that key is rotated), `keys.rs` the routes about the keys: `GET /key-check`,
  which a page uses to tell a key the daemon refuses from a daemon it cannot reach, and `POST /owner-key/rotate`, which
  checks the request's `Admission` for `LaunchOnly` in `authority.rs`), `system_changes.rs` the routes `octoboardd uninstall` and the desktop application's own window
  ask, `POST /system-changes` and `POST /system-changes/clear`, which use the same authority check (the clearing runs
  as a task of its own so it completes if the caller leaves), `ui.rs` the embedded browser UI, served as the browser router's fallback on the same
  origin as the protocol routes (empty, so serving nothing, without the `embedded-ui` feature), `relay.rs` the handler
  of the helper requests a holder relays (it runs the same `callbacks::handle` the HTTP routes run, once
  `AppState::end_adoption` says the adopted sessions exist: reports that arrive before are held in order, questions wait
  up to 20 s).
- `src/protocol/` — Rust types of the wire protocol, one file per concern, re-exported as `crate::protocol`; `codes.rs`
  is the `Code` registry (a core code can be made only there; a provider's code only through `Code::of_provider` from
  its declaration), `errors.rs` the one mapping from a failure to an `error` reply (with `CodedError::require_offered`,
  which refuses an operation a provider does not offer as `provider_unsupported`), `version.rs` the protocol generation
  and the daemon's version the `hello` frame states, `daemon_update.rs` the daemon's own update status
  (`DaemonUpdateStatus`) and its channel, `skills.rs` `SessionSkill`, one entry of the `list_session_skills` reply, `skipped_items.rs` what a launch left out and why (`SkippedItem`), `host.rs` `HostInfo`, the snapshot's `host` (os, path style, file links,
  whether the host can be held awake, `export_projects`, the capability that `export_configuration` reads `projects`, and how the host names its Trash and settings app, built from
  `platform::HostFacts`, and `application`, whether the daemon is a desktop application's own, which the snapshot fills
  from `AppState::follows_application`), `bindings/` the test that renders the types (and the generation) into
  `packages/ui/src/protocol.generated.ts` (`mod.rs`), opening the string enums of every type the daemon sends as
  `Received<…>` (`received.rs`) and laying each declaration out one field to a line (`layout.rs`), `schema.rs` the one
  that renders them as JSON Schema into `contracts/protocol/`, `crosscheck.rs` the one that holds the two renderings to
  the same optional and nullable fields, property by property, and checks that every `ts(...)` attribute that narrows a
  field has a `schemars(...)` counterpart, and `ts_text.rs` the lexing of a rendered declaration that `bindings/` and
  `crosscheck.rs` share; `schema.rs` also holds the field helpers `nullable` and `required_nullable` that a field uses
  to say what its Rust type does not. `compatibility/` is the compatibility guard: the schema may only grow against the
  snapshot of the last release in `contracts/protocol/released/` (`release.json` and that release's schema files),
  unless `GENERATION` is raised. `mod.rs` holds the record, the check and the test on the real files, `norm.rs` reads a
  schema node as the values it accepts, `compare.rs` compares two of them by direction, and `release:version` refreshes
  the snapshot ([`apps/desktop/scripts/`](../../apps/desktop/scripts/README.md)). `attachments.rs` `AttachmentLimits`, the snapshot's `attachments` field whose presence says the daemon takes attached files. `conversation.rs` the wire types of the live conversation feed (its entries, tool calls with the changes they make to files, and
  page limits, and `CONVERSATION_REQUEST_TYPES`, the requests a connection serves itself), `client_dialogs.rs` (a button of a dialog a client lends to external applications), `interaction.rs` (the wire types of a session's pending prompt, `PendingInteraction` in `Session.interaction`: a permission prompt's choices or an ask-the-user tool's questions, and the `QuestionAnswer` an `answer_interaction` carries), `questions.rs` (the wire types of a session's unanswered set of decision questions: `QuestionSet` with its `QuestionImage`s, and `PendingQuestionSet`, which `Session.pending_question_set` carries; the set's content is a `PageContent`). `page_content/` is a report page's
  content: the `Component` tree a session sends with `show_page` (a report, which takes no input) or, with input fields, as a question set's content, and the `Submission` a set's answers come to.
  `kinds.rs` holds each stored kind with the JSON Schema `show_page` enforces and `page_guide` hands out, `check.rs` is the
  validator that reads those schemas and names the failing path (and kind), `rules.rs` the cross-checks a schema cannot
  state (names, defaults and ranges, `visible_when`, a form's submitters, the `pattern` of a text field compiled with
  `regress`), `chart.rs` the chart kind's allow-listed ECharts subset, and `submission.rs` what a question set's answers may carry (`check_answers` reads every shown field against its field and refuses a value for a hidden one; `check_submission`, the check of the answers' keys, is private to it).
  For an expanded question, `rules.rs` identifies and checks the group of fields (`Question`), and
  `submission.rs` checks the selection, the exclusivity of Other and the corresponding note or written answer
  (`check_question`). `PageContent::parse` and `PageContent::check_answers` in `mod.rs` are the entry points; `mod.rs` also holds `INPUT_KINDS` and `FORM_KINDS` (which kinds are input fields, and which make a form) and `first_item_of_kind`, the walk that finds an item of a kind in a page given as JSON, which `show_page` uses to refuse a form. `memory.rs` is the wire
  types of Octoboard's memory (`MemoryScope`, `MemoryEntry`, `MemoryDraft`, `MemoryIndexEntry`, `OrphanedMemory`) and its
  size limits. `composer.rs` the wire types of the session composer's queue (`SendMode`, `QueuedMode`, `QueuedMessage`, `QueuedMessageBase`,
  `QueuedMessageState`, `QueuedMessageFailure`, `SessionMessageQueue`) and of a message's content, its ordered
  `MessageSegment`s (text, mention, image, file), with the helpers every reader of segments uses (`normalised_segments`,
  `segments_text`, `segments_images`, `segments_files`, `segments_with_paths`, `quoted_path`); the rules are "The composer queue" in
  `apps/daemon/PROTOCOL.md`. `extensions.rs` the wire types of the extension library (a package with its stored versions,
  the marketplaces, a marketplace's plugins, a file tree and a file, the update check; the `extension_list` broadcast)
  and `extension_rules.rs` those of a package's assignment rules (`ExtensionRule`, the `extension_rules` broadcast).
  `extensions.rs` holds a connector's types too: the server definition (`ConnectorServer`, a local command or a remote
  http or sse server; each value plain, an environment reference or a secret kept in the credential store, the wire
  carrying only whether a secret is set), its OAuth sign-in (`ConnectorSignIn`), the input forms of the
  `create_connector` and `update_connector` requests and the result of `parse_mcp_json`. It holds the types of a plugin's
  MCP servers too: what the user gave one (variables, environment, headers, whether to sign in), the connection test's result
  (`ConnectionCheck`, `ConnectionFailure`) and `ServerOverriddenBy`, an agent's own server of the same name.
- `src/cli/` — the command line and the modes above; `hook.rs` is the `hook` mode, `channel.rs` the `channel` mode
  (the helper a provider's extension starts from the session's channel script: it long-polls `POST /channel/<session>`,
  prints one JSON line per message and posts the outcome lines it reads), `background.rs` the user's `start`,
  `stop`, `restart` and `status`, the start of a planned restart's successor and the loopback request the commands send
  (`request_over_loopback`), `address.rs` the user's `address` and `address --rotate` and the notes `address` says on
  stderr (`address_notes`, `port_address_notes`, `no_browser_note`; the forward command they give is `browser::forward`'s),
  `owner_endpoint.rs` the `proxy` mode and `address --json`, for a program on the daemon's machine running as its user,
  such as the one another device's application runs over SSH (the owner endpoint is the browser socket on Linux and
  macOS and the owner pipe on Windows; `proxy` carries bytes between its standard input and output and the endpoint, and
  `address --json` prints the owner key, the protocol generation and the release version of the daemon there),
  `uninstall.rs` the user's `uninstall` and `cleanup.rs` its clean-up step, `connection.rs` the `connection` mode, which prints the connection details (`connection_details`) as a line and a QR
  code, `update/` the user's `update [--check] [--rollback] [--channel] [--to <version> [--json]] [--yes |
  --no-restart]` (the server form's update from the command line, over `self_update/`, refused for a daemon that
  follows the application. `update/mod.rs` emits progress records on stderr through `UpdateEvent`.
  `update/report.rs` writes the final JSON outcome on stdout for the desktop application),
  `restart_check.rs` what `restart` and `update` ask the daemon before a planned restart (`POST /restart-check`) and
  whether they go ahead, ask the user or leave it, `succession.rs` how those commands find
  the daemon through a planned restart caught half-way (`find_daemon`, `next_may_come`), tell the daemon that took over
  from it (`succession`, by the predecessor it records) and pass a successor its predecessor on stdin (`handover_input`,
  `handed_over_from`), the process holding the instance lock, which `background.rs` names where the host says
  (`platform::fs::lock_holder`), and `installation.rs` the path the daemon launches a successor, or `start` its daemon,
  from. `octoboardd --version` (clap's, no mode) answers `octoboardd <version>` and touches nothing: it is how an update
  runs a build to see that it starts.

### Coordinator role

- `src/coordinator/` — what each control-socket request does to the stored records and which host-role work it triggers:
  `mod.rs` the dispatcher, then one file per request family (`workspaces`, `projects`, `open`, `resume`, `launch`
  (`route_instruction` says whether the instruction of a launch that is not a new session's goes in as the agent's
  launch prompt, for a provider that declares `resume_instruction_as_launch_prompt`, or is queued as a message; `open`
  goes through it too),
  `restart` (what the restarts of a session's process share: `run` drives the stop and relaunch of an account switch and
  a model change, the other helpers also serve a sharing change; the wait for a stopped process to be recorded down is
  `launch::wait_until_stopped`, which restarts, account sharing and the open in the agent's application all use), `bindings` (binding a session to an owner, for the MCP
  `bind_to_session` tool and the user's `bind_session` request alike), `lifecycle` (archiving, deleting, and a session's
  own archive when its work is finished: `lifecycle/finished.rs`; `lifecycle/record_trash.rs` is where the Trash is taken for the agent's records of deleted sessions, `host_trash`, and the move of them, which archive clean-up uses too), `handoff`, `native_app` (opening a session's
  conversation in its agent's desktop application, `open_session_in_app`, which archives a session that is not archived
  first, and the `probe_native_apps` answer: which
  agents' applications are installed and which sessions' conversations they can see), `account_switch`, `model_change`,
  `account_sharing`, `accounts`, `settings`, `pages` (a session's page list and withdrawal, and `submit_page`, which refuses every form submission: a page is a report, and the user is asked through a question set), `questions` (a session's unanswered question set: `ask` stores it for the `ask_questions` tool, `get_question_set` is the panel's read, `submit_question_set` takes the answers as the page's submission plus the segments of written answers, claims the set so that one answer wins, moves the files the segments name through `session::queued_files` and writes the answers into the session as a message of Octoboard's own, with the set released again only when the delivery certainly failed; `withdraw` and `settle_at_start` end sets of archived sessions and answers interrupted by a stop, and `withdraw_pending` ends a session's set at its agent's request (`withdraw_questions`) unless its answers are being delivered; the only writer of `store/questions.rs`; `may_have_written` tells a failed write that may still have reached the session), `memory` (Octoboard's
  memory, the one place its entry rules and operations live for every caller: the sessions' memory tools, the clients'
  requests of the same names (its `requests` submodule), a project's removal and the configuration import; a write goes
  through the `*_and_announce` functions, which tell every client), `processes`
  (listing, stopping and keeping the process trees a client sees), `messages` (the user's own `send_message`, whose content is its `segments`, and `send_command`; `shaped_message` turns the segments into the message's text and, with images, the `Shape::Images` pieces in the order the user placed them), `skills` (`list_session_skills`: the skills a session's agent offers the client's skill picker, listed through `AgentProvider::skills` from the session's working directory, account directory and compatibility sources, on a thread of its own and waited for within a deadline), `composer` (the session composer's queue: the requests that create, update, mode, move, withdraw, transfer to another session of the same level (`in_transfer_scope`) and send a queued message and set a session's default send mode, and the sending itself, by the daemon once the session is idle or at once by the user, resuming a session that has no process; every message goes through `messaging::delivery` as the user's own, its blocks set apart by blank lines as it is written (its `paragraph_breaks` submodule), and `composer::after_drain` is what a drain of the session's delivery queue calls back; the queue's state is `state/composer.rs`, and `state/composer/box_waits.rs` what clients are told of the messages waiting on an input box, the queue's and the held ones), `interactions` (`answer_interaction`: the user's answer to a session's published prompt, pressed by `session/interaction/press.rs`), `client_dialogs` (the blocking dialogs connected clients lend to external applications, `AppState::client_dialogs`: held in memory as long as the publishing connection and answered once; the client performs the effect), `auto_switch` (moving a session off an
  account whose usage limit stopped a turn, reached by lower layers through `AppState`'s hooks).
  `account_switch::switch_session_account_if` uses `AppState::raise_switch_notice` to register the automatic switch's
  standing notice under the claim once the replacement process is up. `validate` holds the checks
  of request text fields (`required_prompt` refuses a prompt that is blank once its control and invisible characters
  are stripped, as a launch reads it as none, `session::term::is_blank_once_stripped`; the UI's
  `scheduledTasks/blankPrompt.ts` and the iOS app's `BlankPrompt` are the same rule, and `testdata/blank_prompt_cases.json` holds the three together); the requests that edit settings, a workspace, a project or an account carry `base_versions` and
  run through `settings::update_settings_checked`, `workspaces::update_workspace_checked`,
  `projects::update_project_checked` and `accounts::update_account_requested`, which check under
  `AppState::checked_write`), plus `conversation_feed.rs` (following a session's conversation from a control connection: a `Connection`, the worker
  that serves one connection's `subscribe_session_conversation`, `read_session_conversation` and
  `unsubscribe_session_conversation` in order and forwards the feed's events to it, and in `conversation_feed/follow.rs`
  the task per followed session that polls the conversation's files, finds them again when they move and rebuilds or
  replaces the feed; `mod.rs`'s dispatcher refuses these three, which the connection serves), `workspace_workdir.rs` (a workspace's working directory: the canonical
  `octoboard-instructions.md` content, with the workspace's memory index while the memory setting is on, exposed under each provider's declared instruction filename by a link, import or
  copy, and its removal), `exit_watch.rs` (the exit watcher every launch starts, and `unregister_live`), `early_exit.rs` (the early-exit relaunch: the exit watcher asks `relaunch_if_early` before it records an exit, and a CLI that exited by itself within a short window of its start, with no sign of an interactive program and no key typed into it by a client, is started again one tier down, once per tier, with the lower tier's notices raised once it is up and a lower tier that stayed up remembered per agent, program and version), `adopt.rs` (at
  start, matches the terminals the holders kept running with the store: a session's is adopted into a rebuilt
  `LiveSession` and watched like a launch of the daemon's own, with its messages going through the private server its
  holder kept running as the terminal's companion, where the provider's `rebuild_launch` links to it again; a shell
  terminal's is put back, any other is ended; its module doc has the rules), `adopt/idle.rs` (watches sessions taken over
  from holders of another build and ends eligible idle launches through `LiveSession::end_if_idle`, with `exit_watch`
  recording the interruption), `unlinked.rs` (what a holder that cannot be
  linked to runs: claimed at start from the store's record of where each launch runs, taken over once the holder is
  linked to, interrupted once it is gone; the screen a planned stop saved for a session whose holder is gone at the next
  start becomes its preview, `unlinked::keep_screens_as_previews`), `planned_stop.rs` (the daemon's planned stop: every
  terminal handed over to its holder, each handed-over screen saved for the next daemon, the holders parted from and
  left running, nothing ended or recorded; an ordinary stop asked for meanwhile cuts it short), `stop_check.rs` (what a stop would interrupt, `stop_impact`), `system_changes.rs` (the daemon's part of the clean-up before Octoboard is uninstalled, which only `octoboardd uninstall` and the desktop application's own window reach, through the local routes of `server/system_changes.rs`: `EXCEPTIONS`, the daemon's registered exceptions to P9 that have something to undo, each with what of it is in effect, read from the store alone, and clear all of it, held in its feature's module as `account_sharing::EXCEPTION` is, and `extensions::CONNECTOR_SECRETS_EXCEPTION` (`extensions/connectors/clean_up.rs`) for the connectors' items in the credential store or the secrets file; `list`, `listed` and `cleared`; `system_changes/wire.rs` the answers' types, `SystemChange`, `SystemChangesListed` and `SystemChangesCleared` among them, which are no part of the protocol), `handover_check.rs` (the
  `handover_check` request: given the next daemon's holder floor and version, which running sessions and shell
  terminals, and which shell terminals of holders not yet reached, a planned stop followed by that daemon would not
  carry over, judged by `holder::compat::Range`; and `restart_impact`, the same read as a window asks the user about it,
  for `POST /restart-check`; each `ImpactSession` carries the session's agent and its account as a client names it,
  `ImpactSession::of`, which `testdata/session_account_cases.json` holds to the UI's `sessionAccount`),
  `remote_push/` (alerts for enrolled phones: `config.rs` starts delivery with private or embedded settings after adoption,
  `mod.rs` records ownership during publication and hands out attempts asynchronously, `ledger.rs` holds the bindings, waits, occurrences and queue as plain
  bookkeeping given the time, `service.rs` signs the requests and reads the answers behind an injected `Transport`, and
  `file.rs` keeps the ledger in a file of its own while there is a binding),
  `archive_cleanup.rs` (a daemon task) and `resume_on_start.rs` (a
  daemon task: at start, resumes the interrupted sessions when the `resume_sessions_on_start` setting is on, through the
  same path as resuming an interrupted session; the store lists them, `Store::list_interrupted_sessions`, and the
  adopted ones are not among them, as they never stopped), `extensions.rs` with `extensions/` (the requests on the extension
  library: import, list, read a package's files, turn a package, one skill or one MCP server of a plugin on or off, delete; `connectors.rs` with
  `connectors/` the connectors, the library's third kind of package, a standalone MCP server kept as a record with no files and no
  versions: create and update one (a secret's value is kept in the credential store under a fresh reference, the record holding
  only the reference), `parse.rs` the servers of an MCP JSON as the connectors that would be created, `sign_in.rs` signing
  Octoboard in to and out of a connector's remote server with OAuth (and `submit_callback`, completing a waiting sign-in from a pasted callback address), `forward.rs` forwarding a session's MCP messages to such a
  server with the sign-in's token (`forward_to_connector`, behind `POST /connector/:token/:id`), and `clean_up.rs` the
  connectors' items of the clean-up before uninstalling; `source.rs` where a package or marketplace is read from, as it is written (a folder, a zip, a git URL, `owner/repo[/path]` or a GitHub tree URL: parsed, then prepared by a clone or an unpacking), shared by the import and marketplace requests; `skills.rs` `inspect_extension_source` and `import_extension_skills`, which list what a source holds and import the skills picked from it, each as a package of its own; `plugin_servers.rs` configuring the MCP servers a plugin declares
  (`update_plugin_server`, what a new version does to what the user gave) and the listing's marks that follow the login
  shell's environment (`on_capture_changed` is hooked here); `connection_test.rs` the connection test of a connector's or a
  plugin's server (`test_connector`), which connects as an agent would and keeps the outcome in `state/connection_checks.rs`, and
  `spawn_start_tests`, the daemon task `main.rs` starts (`StartWork::ConnectionTests`) to test each enabled server with no result yet;
  `auto_oauth.rs` the OAuth default for a new connector (`create_connector` with `detect_oauth`) or a newly installed
  plugin's server. It takes the first connection test's authentication challenge from `connection_test.rs`, checks the
  published endpoints through `extensions/oauth.rs` and applies the default through `connectors.rs` or `plugin_servers.rs`;
  `marketplaces.rs`
  the plugin marketplaces and what is installed from them: add, refresh and remove a marketplace (alone, or with the
  packages installed from it), list its plugins, install
  one, check for and install updates, and the removal of a version no unarchived session was launched with, with every fetch
  on a thread of its own that a stop does not wait for; `spawn_automatic_updates` is the daemon task `main.rs` starts for
  the packages set to update by themselves; `built_in.rs` installs the built-in packages at start;
  `resolve_for_launch` is what a launch asks, and records the versions the session was given, before the agent starts),
  `extension_rules.rs` (a package's assignment rules: read and replace, with a revision that refuses a stale replacement),
  `scheduled_tasks.rs` with `scheduled_tasks/` (the
  requests of the scheduled tasks, whose launch settings are checked through `open.rs`'s `check_saved_open`, a task
  being refused for what would refuse the session it opens, and the check-only `check_new_scheduled_task`,
  `check_scheduled_task_changes` and `check_run_scheduled_task`, which the MCP tools call to refuse before asking the
  user; `next_run.rs` the pure function from a schedule, an
  instant and a time zone to the next run, and the zone itself, `local_zone`; `runs.rs` one run: it opens the session
  through the same path as `open_session` and records the run, for the scheduler and for `run_scheduled_task`;
  `script.rs` a task's script step, run by `runs.rs` before the session opens (the shell an inline script runs in is
  `platform::shell::script_shell`, the run `processes::subprocess::run_tailed`; `Running` is the guard that counts a run
  in `AppState::scripts_running` while its script executes, and the condition on the result decides whether a session
  starts); `auto_archive.rs` the watch that archives a run's session after its first turn, for a task with
  automatic archiving on; `scheduled_tasks.rs`'s `wire_task` and `broadcast_task` are the one way a task is put on the
  wire or sent to clients, filling `script_running`;
  `scheduler.rs` the scheduler, a daemon task that `main.rs` spawns after the start-up resume and reconciliation, which
  catches up at start what was missed and then runs each enabled task as it comes due, woken early by
  `AppState::scheduler_wake` when a task changes; its first pass waits, for at most a minute, for `accounts/quotas/`'s
  `first_readings_taken`, so that a run does not choose an account before the accounts are known) and `remote_access/` (`mod.rs`: `RemoteAccess`,
  `AppState::remote_access`: Allow apps to connect over SSH and, on Windows and macOS, Allow browser access with its browser port beside it, two settings of their own, offered in a
  daemon that follows the application, and, as browser access and its port alone, in the server form's daemon
  (`begin_server`: its socket and owner key are its own, so applying the setting opens or closes the port and leaves them); applying them opens or closes each way in apart, remote access's owner socket (macOS, Linux) or owner pipe (Windows) and browser access's browser port, each a `Way` whose connections are told when it closes (`browser::WayClosed`), holds the owner key while either is open (the server form's, whose owner socket serves a remote window, sends its connection details and server addresses while it holds it) and refuses it, closing what it admitted, once neither is, writes the owner
  record's `owner-key` and `browser-port=` tokens again and broadcasts `remote_access_updated`, all under one `changing`
  lock that a rotation of the owner key, `rotate_key`, takes too. Control writes use `begin_change` to revalidate the
  caller after taking that lock. `connection_for` answers `connection_details` with details for the host and SSH port chosen by the client, over any connection since they hold no secret; `ways.rs`: the `Way` and its listeners, and how the owner socket, the owner pipe and the browser port are opened and the failure each says; its tests sit in topic files beside them, with `test_support.rs` holding what they share); `push.rs` the
  push service the snapshot names and the requests on push bindings, handed to the `AppState::remote_push` that
  `remote_push/` starts, and answered as by a daemon with no push service while that is empty. `remote_push/config.rs` selects a private override or desktop build settings after startup reconciliation and supplies the bounded HTTPS transport. `remote_push/key.rs` loads or atomically creates the identity used by the daemon and `push-public-key`.
- `src/session_request/` — a session asking the user to approve something (`request_session`, `request_resume_session`,
  account switch, handoff, project migration, a scheduled task or extension library change, or a claim on branches
  no session is responsible for): `mod.rs` the wait, `registry.rs` the requests the daemon holds, `request.rs` what a request is, `change.rs` the account switch and handoff variant, which also holds the
  once-only `Perform` an approval runs and `run_replacing`, the unasked run the three kinds of change share,
  `scheduled_task.rs` the scheduled task variant (`ask_to_change_task`, with nothing for the user to edit), `extension.rs` the
  extension library variant (runs approved writes once and carries a sign-in page back through the approving control
  request separately from the MCP result),
  `carry_out.rs` what an approval does (a branch claim through `branch_origin::claim`, or a migration through a checked
  project update among them), and `outcome.rs` the wording of the outcome.
- `src/messaging/` — every message Octoboard writes into sessions: `delivery.rs` (gates, queueing, what became of each
  message; `write_shaped_off_runtime` writes a message of Octoboard's own that has images), `outbox/` (`mod.rs` the per-session ordered queue, which also keeps how a message of images or a slash command is to be written (`session::term::Shape`) and drops such a message at a handover instead of carrying it as text, except one marked by `push_octoboards_shaped` (a message of Octoboard's own with images whose files outlast the process, carried with each image as its path), sealed at a planned stop's handover, which also keeps the tickets a refusal failed, and whose holds include the one a restart puts on the queue so it is carried into the relaunched process; a daemon's tickets start from the clock, `Outbox::seeded_from_clock`, because an agent's own queue keeps a message's id across runs; it keeps the session that sent each message a session sent, by ticket, past the write and through a write again (`note_sender`, `sender_of`, bounded); it marks the tickets of messages handed over from a session's composer queue (`push_composer`, `mark_composer`), tells the composer queue what a drain made of each (`ComposerLeft`) and never carries one elsewhere as text, since the queue still holds it, except one the daemon wrote again under a new ticket (`redelivery.rs`'s chain below), which is carried as plain text; `redelivery.rs` the latest sixteen messages written into each session's terminal and writing one again once the agent gave it back at a cancel and it was cleared from the input box unsent, at once (`redeliver`) or held until another message is taken for the session (`redeliver_held`), or once the agent dropped it at a cancel (`redeliver_dropped`, which the agent reporting its text sent takes off the queue again while it is held, `withdraw_dropped`), and the messages a session's own server or channel took, one of which is queued again, held, when that server or channel says the agent gave it back (`note_taken_by_transport`, `redeliver_returned`), `MAX_REDELIVERIES` times at most, a give-back that comes while the drain is still writing the message being kept until the write is over (`begin_write`, `Returned::Writing`, `PromptSignal::given_back_while_written`), and the followed-ticket chain (`follow`, `composer_origin`, `tells_composer`, `FOLLOWED_KEPT`): a composer message the daemon writes again under a new ticket stays the composer queue's, what becomes of the new ticket told as of the message the queue wrote; `tests.rs`, with the test-only `Outbox::queue_held` and `Outbox::drains_started` that other modules' tests use), `cleared_messages.rs` (`AppState::write_dropped_messages_again`, called where a hook, the status reports or the cancel a provider declares its reports carry beside its hooks say a turn was cancelled, for a provider whose cancel drops the messages it held, `ScreenReader::cancel_drops_held_messages`; `AppState::redeliver_cleared_message`, which `session/draft_clear.rs` calls to queue such a message again, and `AppState::message_returned`, which a session's own server or channel calls through `session::term::MessageTransport::on_returned` for a message it took and the agent gave back, and which sends the `message_given_back_unsent` notice where the message cannot be written again; `AppState::tell_sender`, which tells the session that sent a message that may not have been carried out, through `delivery::write_or_keep` on a thread of its own), `untaken_messages.rs` (`AppState::watch_untaken_messages`, called where a turn closes by its end, and `AppState::tell_untaken_messages`: for an agent that confirms writes by reported prompt, the messages written during the turn and not reported taken by its end and a grace after it, told by `message_not_taken` and to their senders), `write_queue.rs`
  (`AppState`'s queuing, flushing and holds over it, which after a drain calls the composer queue's dispatch, `queue_users_composer` for a composer's message, `queue_first_task`, which queues a launch's first task ahead of the rest through the outbox's `push_kept_first` and keeps it in the store until it is written, and the notice of a refused message), `script_result.rs` (the block of a scheduled task's script result appended to its prompt as the session's first task, with the whole of both kept tails), `restart_outbox.rs` (the messages still queued at the handover,
  saved for the next daemon and requeued by it), `reporting.rs`, `usage_limit.rs` (arming the hold on Octoboard's own writes once a turn stopped on the account's usage limit, and releasing it; the hold's state is `session/usage_limit.rs`'s), `capacity_retry.rs` (the retries of a Codex turn that stopped at its model's capacity; its
  waits live in `AppState::capacity_retries`), `sharing.rs`, `naming.rs` (how a message names a session, a place, a
  quoted body),
  `owner_notices.rs` (every notice to an owner), `texts.rs` (fixed texts in Octoboard's own name, among them the message that carries a question set's answers, `question_set_answers_segments`, and `question_note_for`, the provider-specific wording of `unanswered_questions_note` shared by `coordinator::messages::with_unanswered_note` and `cli::hook`),
  `sender_notes.rs` (the one way a session is told what became of messages it sent that were not carried out, or that
  ran after all; a composer's message among them is placed back in its queue), `untaken_messages.rs` (messages no turn took, told after a grace or at once when the process goes),
  `cleared_messages.rs` (messages cleared, dropped or given back at a cancel, written again or told).
- `src/handoff/` — the handoff package built for a session another takes over (its conversation, branches, owned sessions and background tasks): build, render and file. The
  `handoff_session` operation is `coordinator/handoff.rs`, which also judges when a session may be handed off
  (`refuse_unless_it_can_be_handed_off`).
- `src/branch_origin/` — which session is responsible for a git branch: the record (`record.rs`, `target.rs`), the
  reconcile against the repository's branches (`reconcile.rs`), forks (`forks.rs`), transfer (`transfer.rs`), claiming
  branches nobody is responsible for (`claim.rs`: the claimability check and the record write under the repository
  gate), and `session_branches.rs` for the listing and shared local tip reads (`local_tips`). `target_moves.rs` owns
  target tip snapshots and the checks that turn a change into a notice to the responsible session. It shares one
  debounced read across a repository's worktrees and sends the notice through `messaging::delivery::write_message`
  with wording from `messaging::texts::target_moved`. `gate.rs` holds this state and `KeyedGates`, the keyed mutex
  branch cleanup shares.
- `src/branch_cleanup/` — cleaning up branches and worktrees bound to archived or deleted sessions.
- `src/removal_safety/` — which folders and linked worktrees can be moved or removed without taking away what belongs
  to something else. `project.rs` checks project folders for removal and relocation, and provides `folder_to_trash` for removal.
- [`src/session_git_hooks/`](../../apps/daemon/src/session_git_hooks/README.md) — the git hooks of a project session and
  the `git-ref` and `gate-hook` modes.
- `src/cross_project_guard/` — keeping a project session to its own project, in two layers behind the Agent behavior
  setting `keep_sessions_in_own_project`: the edit layer, where `list.rs` builds the launch's list (other registered
  projects' roots, the session's own roots and repository, the shared directories) and writes it into the session's
  scratch directory with the session's provider id, and `hook.rs` is `guard-hook`, which asks that provider's
  `HookInterpreter` for the payload's edit paths and working directory, checks them against the list, and asks the
  interpreter to word a refusal; and the git layer, where `repository.rs` judges whether the repository a session's git
  is updating belongs to another registered project, which `session_git_hooks/gate_inputs.rs` sends the hook. The
  adapters inject the edit layer (`adapter/hooks.rs`, below).
- `src/revert_gate/` — the revert gate engine run in-process by `gate-hook`: `local.rs` decides a ref update, `push.rs`
  a push, `report.rs` words a rejection, `content.rs` the content criteria, `git.rs` the gate's own `git`.
- `src/config_document/` — export and import of the configuration document that carries state between devices, selectable by Settings section (`protocol::SettingsSection`) and, for accounts, by agent (`import/accounts.rs`)
  (`upgrade.rs` brings a document of an older version up to the current one before it is read, so an inspection and an import see the same document; `connectors.rs` and `import/connectors.rs` the extension library's connectors in a document (only connectors travel, never a secret's value or a sign-in) and their import, `import/projects.rs` places an imported project, `import/progress.rs` broadcasts the `configuration_import_progress` events of a running import); provider settings travel as the explicit choices of the settings
  their descriptor marks `exported`; a workspace's memory entries travel in the document too (the entries that are not
  local), each stored again as a new entry at import.

### Storage and state

- `src/store/` — the coordinator's SQLite `Store`: `schema.rs` (the current schema, the `MIGRATIONS` that bring an older
  database up to it and the checks on a file before it is opened, `Store::SCHEMA_VERSION` and the reads of a file's schema version and of the copies a migration kept (`Store::peek_schema_version`, `Store::migration_backups`) that the self-update's rollback checks use, and `Store::open_unchanged`, a store read as it is, which `uninstall --dry-run` reads; `schema/v{N}.sql` keeps each released past version's
  schema for the migration tests once there is one), `rows.rs`, one file per table family (`settings.rs` the application
  settings, `memory.rs` the entries of each workspace's memory and of each place's (a host and a directory), `provider_settings.rs` the user's explicit choices of each provider's settings and the value in effect of
  every one, `held_terminals.rs` which holder runs each session's launch and each shell terminal, and the names users
  gave shell terminals, `scheduled_tasks.rs` the scheduled tasks and the last runs kept of each, `extensions.rs` the extension library's records (packages and their stored versions, a connector's server and revision, the references to its secrets and its OAuth sign-in, marketplaces, and which versions each session's launch was given), `plugin_servers.rs` what the user gave each MCP server a plugin declares, kept by package and server name so that it outlives the plugin's updates, and `extension_rules.rs` the assignment rules and their resolution for a launch (`resolve_extensions`), `questions.rs` the question sets sessions wait to have answered (at most one per session, replaced as a whole, with the mark that one submission is being delivered), `queued_messages.rs` the session composer's queue of unsent messages, `queued_messages`, each message's content stored as its `segments` alone, written a session's whole queue at a time, or two sessions' together for a transfer (`replace_two_queues_owning`), and each session's default send mode, `sessions.send_mode`), and `failure.rs`, the store's own `Result` and `StoreError`, which codes the SQLite failures to read or
  write Octoboard's database the user can fix (read-only data folder, full disk, a file that cannot be opened or read)
  as `store_write_failed`.
- `src/state/` — `AppState` (`mod.rs`) with one file per concern of live state (whether the daemon was started for a
  clean-up run and what such a run leaves out, `clean_up_run.rs`;
  `scripts_running.rs` (`ScriptsRunning` counts executing scripts for `ScheduledTask::script_running` and tracks whole runs from `AppState::admit_scheduled_run` until they end, so `main.rs` can wait for them at shutdown with `wait_for_runs`); running sessions, claims, status (`status.rs`, where `AppState::wire_session` lays a session's unanswered question set over its status as `pending_question_set`, with the id of the set it replaced (`supersedes`) read once per set and kept in `AppState`'s per-session memo, `question_set_supersedes`, which `forget_question_set` drops when the set goes and `forget.rs` with the session),
  titles, turns, the tool calls a turn's hooks reported open or waiting on the user (`tool_calls.rs`, which also lowers a session's hand once the prompt it waited on has left the screen: `AppState::interaction_left`), the background
  work each session's agent said it left running (`background.rs`, which also looks every scan interval at the tasks that run only a service on a listening port and marks them `standing` once their shape has stayed the same over several looks) with its copy in the data directory that survives a
  daemon restart (`background_store.rs`, `paths::background_tasks_path`), sharing status, git
  status, requests, availability, hooks to the automatic account switch, whether the host is held awake
  (`keep_awake.rs`), the latest connection test of each connector and plugin MCP server and the tests running now
  (`connection_checks.rs`, which also holds the turns that bound how many tests run at once and outdating a running test after a change to its server), the last MCP server check inputs for each agent, account and project and their latest
  results (`server_overrides.rs`), both in memory only, the standing notices of each session's running launch (`standing_notices.rs`: `AppState::raise_standing_notice`, `raise_switch_notice` and `withdraw_standing_notice`, held in memory while their condition holds, served on the session's record, and dropped with the launch's process. A daemon adopting the launch restores its startup notices from the terminal's meta), forgetting a record (which also drops the session's followed conversation), the adoption gate a holder's relayed requests wait on, the sessions claimed
  for a holder that cannot be linked to (`unlinked.rs`), the per-session MCP tokens and whether the server holding a
  session's token has answered a listing of its tools (`mcp_tokens.rs`: `note_mcp_tools_listed`, and
  `awaits_tool_listing`, what holds the writes of a launch whose provider declares `AgentProvider::awaits_tool_listing`
  until the listing or its bound, `LiveSession::await_tool_listing`), the stop asked for, its escalation and the refusals of a
  planned restart (`stop.rs`), the barrier a planned stop raises against changes to terminals (`handover_barrier.rs`:
  `AppState::admit_change` and the admission it returns), what the application says over stdin before it quits, which
  tells a quit from a crash (`application_note.rs`), the screens a planned stop saved, written and loaded with the
  versioned file and consumed per holder once the adoption is committed or a gone holder's preview is written
  (`restart_screens.rs`), the colours last reported by any terminal client, stored in the settings and restored into
  `AppState::display_fallback` at start (`display_fallback.rs`: `AppState::restore_display_fallback`, whose writer
  task `run_daemon` closes and awaits at the stop), and `field_versions.rs`, the version of each field of the settings, workspaces, projects and
  accounts a form edits, with the lock of checked writes; `field_versions/paths.rs` lists the versioned paths),
  `composer.rs` (`ComposerQueues`, `AppState::composer_*`: the session composer's queues, kept in the store and mirrored in memory with what each message's hand-over to delivery stands at, every change made and the whole queue broadcast as `session_message_queue` under one lock; the dispatch rules for a message by its mode and the session's idle, what delivery later reports of a message put back in its place by its ticket, and `AppState::composer_dir`, the directory of a session's queued files, `paths::composer_dir`), `conversation_feeds.rs` (`ConversationFeeds`, `AppState::conversation_feeds`: one `FeedChannel` per session a
  connection follows, holding its entries as last published, epoch and broadcast of changes, made for the first
  subscriber and dropped with the last or when the session is forgotten; the task that fills it is
  `coordinator/conversation_feed/follow.rs`, which parses into a `FeedOut` of its own outside the feed's lock and
  publishes only what that changed, so the requests that read the feed never wait on a provider's parsing),
  plus
  `bindings.rs` (the read-only walks over which session is bound to which) and `refusals.rs` (the locked and archived
  refusals every operation on a session shares).
- `src/agents/` — what the daemon knows about each agent CLI apart from launching it: availability (`availability.rs`;
  `redetermine` judges one agent again after an update changed what its binary resolves to), `cli/` (the installed CLI's
  version, how it was installed, the latest version published, and its update, described in "Agent CLI versions" of
  `PROTOCOL.md`: `install.rs` tells the install method from the binary's path, the paths its links pass through (`hostfs::links::link_chain`) or an installer marker beside it.
  It records the matching package for an npm install and uses that package and prefix in the update command.
  `latest.rs` reads the latest version for the detected install, with the npm registry and the makers' manifests behind the
  `VersionSources` seam (`Network`, over HTTPS alone), through the proxy of the user's shell environment
  (`env_shell::proxy_for_url`, which `self_update/fetch.rs` shares), `mod.rs` holds the statuses (`AgentClis`, in
  `AppState::agent_clis`; runtime state, never stored, with statuses and running claims held in `PerAgent`) and the
  check orchestration, `update.rs` runs an update with its output in a file under `paths::agent_cli_updates_dir`, so
  that an update still running when the daemon ends is not broken by it, and words the failure), `models.rs` (the
  `ModelCatalogue` interface a provider lists its models, and the families of a `model_family` setting, through, with
  the cache, the command runner and the checks around the lists), launch settings (`launch_settings.rs`: the model, effort and compatibility values a launch level
  holds, and their checks and normalization), `json_rpc.rs` (reading JSON-RPC replies, shared by Codex's app server,
  Grok's ACP stdio and GitHub Copilot CLI's SDK server), `detect.rs` (which agent a project is set up for, from the marker files at its top level).

The shared ACP client was removed because GitHub Copilot CLI's ACP mode yields no catalogue, Qwen Code reads
`settings.json`, and OpenCode asks its own server. GitHub Copilot CLI's SDK catalogue keeps its failure mapping
and deadline in `adapter/copilot/models.rs`.

### Agent accounts

- `src/accounts/` — accounts: `ops.rs` (`AccountOps`, what `AgentProvider::accounts` gives: a provider's quota source (`quota_source`, by default its CLI quota probe),
  kick, sign-in email, sign-in reading (`sign_in_state`, for a provider with no plan quota), reset credits, sign-in flow, MCP inventory reader, MCP server sign-in, shareable configuration
  items and plugin registries, thread registry), `background_cli.rs` (an agent CLI run for an account in the background,
  shared by the login and the MCP server sign-in: the `Process` it runs in on pipes, killed with its whole session when ended
  early, the `Line`s it says, and `SigningIn`, the count under the account's directory that refuses a change of its
  sharing; `background_cli/terminal.rs` is the same run on a pseudo-terminal of its own, `TerminalProcess`, for a CLI
  that asks its question only where its stdin and stdout are a terminal: the terminal is `platform::term`'s, its
  output is cut into `Line`s while the CLI runs (at line ends and at the cursor moves of a host that repaints the
  screen, a cursor-forward sequence read as a space), a prompt the CLI waits at handed over as an unfinished line once the
  output has been silent for a moment, one line is written back with `answer`, and a stop or a drop kills the session,
  reaps the CLI and hangs the terminal up, `drain` handing over what it has still to say after it exits; nobody answers the CLI's terminal queries), `credential_presence.rs` (whether the host's credential store holds an item, by presence
  alone and never its content: `item_present` runs `platform::credential_store`'s query through `run_bounded`, and
  every way of not getting an answer reads "cannot tell"), `mcp_inventory.rs` (an account's MCP servers and platform connectors read through the agent's CLI: the
  `McpInventoryReader` interface, `read_server_definition` the definition of one configured server for a copy into the library, and one reading per account at a time with later requests joining it, keyed by the
  account's directory too, and the helpers the readers share to map a failed query to an unavailability; Codex's reader
  is `adapter/codex/mcp_inventory.rs`, Claude Code's `adapter/claude/mcp_inventory.rs`, Grok's
  `adapter/grok/mcp_inventory.rs`), `mcp_sign_in.rs` (signing an account in to and out of an MCP server through the
  agent's own commands: the `McpServerAuth` interface, the runs held in `McpServerAuths`, one per account and server,
  and `request`, which starts or joins one; Codex's is `adapter/codex/mcp_auth.rs`), `quotas/` (plan quota read from the
  agent's CLI, poller, judgement, kicks, reset credits; `probe.rs` the `QuotaSource` a provider reads its quota from (`Cli`, the `QuotaProbe` interface with the conversation it
  runs, for every provider but one; `Direct`, the `DirectQuota` interface, a request of the daemon's own, for OpenCode Go alone, whose `ReplyProblem::NothingKnown` is an empty reading saying nothing of the sign-in); a CLI probe's launch (its arguments and variables in `QuotaProbe::launch`, with an isolated `RunHome` from `AccountOps::run_home`
  under `paths::agent_query_homes_dir` where the CLI needs one; its `framing` and the
  `steps` its input is written in; reading the reply, and which other lines of the CLI are errors, `is_error_like`, with `marks_error` for the
  providers whose CLIs mark them in the common way; under test every probe also gives its stand-in data, `test_fixture`,
  which `probe/test_support.rs` builds the generic probe tests from, and each provider's reply tests are in
  `adapter/<id>/quota/tests.rs`; `quota_windows.kinds` of the descriptor, `QuotaWindowKind` with `is_model_own`, says which windows a provider has and which never mark the account used up), `reset_credit.rs` the `ResetCredits` interface, `observation.rs` telling a window that is counting from one that
  has not begun by how its reported reset time moves across readings, for every agent, `sign_in.rs` the `SignInReading` that
  `AccountOps::sign_in_state` gives for a provider with no probe, which the poll publishes in the same account quota
  entry in the probe's place, the email falling back to `AccountOps::email`), `login/` (background sign-in;
  `flows.rs` the `LoginFlow` interface with the `Flow` it drives and, for a provider whose sign-in only one login can
  use, the code a second is refused with, how long the daemon waits for the sign-in where the provider declares its own
  (`timeout`; else `LOGIN_TIMEOUT` in `mod.rs`, which an MCP server's sign-in always takes), and `looks_like_device_code`, whether a piece of what a login prints is a device code; `Progress::ask`, how a flow puts a
  provider-defined `LoginQuestion` to the user and waits for a yes/no, secret-text or choice (one of the offered options) answer through
  `answer_account_login_question`. The login's `answer` in `mod.rs` checks the kind and passes the response to the
  flow. A flow that waits on a loopback callback gives its address with the page (`Progress::waiting`, read with `sign_in_callback::loopback_callback_in` where the page names it), and `submit_callback` in `mod.rs` completes the login from a pasted address through `sign_in_callback::submit`. The login timeout pauses while the question is open (`login_clock` in `mod.rs`)), `dirs.rs`, `relocate.rs` (copying a session's record into another account's
  directory for a switch), `thread_registry.rs` (the `ThreadRegistry` interface of a provider's thread database, shared
  by the switch's copy and the shared configuration, with `RowError`, the failure of one row carrying a shared cause,
  and `relocation_code` for a provider's own relocation refusal; Codex's is `adapter/codex/threads.rs`), `trash.rs`,
  `choice/` (which agent and account a session opens with: `mod.rs` resolving a session's own, `started.rs` one a
  session starts for another, `automatic.rs` the choice of agent and account for every new session that names no account (another agent only for a scheduled task whose agent is on Automatic; `first_openable_agent` the agent such a task's saved settings are checked for), the order of an agent's accounts and the account an automatic switch moves a session to (`switch_target_except`), `standing.rs`
  whether and why an account cannot open one, `refusals.rs` the refusals of one that cannot and the `no_usable_account` refusal of an opening that found no account to use, which names what `automatic.rs`'s `passed_over` gives: each unusable account and each agent that is not installed).
- [`src/accounts/shared_config/`](../../apps/daemon/src/accounts/shared_config/README.md) — an account sharing its
  agent's default configuration directory.

### Host work: git and filesystem

- `src/git/` — the one layer for running `git` and reading repository layout from disk: `env.rs` the settings every
  command shares, `run.rs` building and running (`Runner`), `layout.rs` and `repo_files.rs` where a repository's files
  are and what they say, `reflog.rs` a branch's creation entry, `worktrees.rs` worktrees and their changes,
  `isolated.rs` the reads isolated from the user's environment (with their deadline and stderr ceiling),
  `pathspec.rs` how a path goes to `git` so that it names exactly that path on every host,
  `remote_branches.rs` the lookup of a branch's remote-tracking branch and of the remote default branch, and the small
  readings of git's text shared by several families (`object_id.rs`, `remote_branch.rs`, `tree_entries.rs`).
- `src/project_git/` — git work on a project's own repository: header, status, pull, push, switch, restore, remote, the
  ref watch (`watch.rs`), the re-read after a session's git moves refs (`ref_moves.rs`), clone; `debounced.rs` is the
  scheduler `watch.rs` and `ref_moves.rs` share. `status.rs` holds the checks; `pull.rs` is the manual pull
  (`pull_project_branch`: its plan, the fast-forward, the confirmed merge, and the refusals), which `status.rs` calls
  into, `other_branches.rs` the automatic pull of the repository's other local branches (`fast_forward_other_branches`,
  which `status.rs` calls after a check and when the setting is turned on), and `mod.rs` holds the helpers pull, push
  and switch share (`not_a_repository`, `no_git_or`). The ref watch, session ref reports and completed checks also
  schedule reads for `branch_origin::target_moves`.
- `src/browse/` — project-browsing reads for the control socket and the MCP read tools; `mod.rs`'s `serve` is the entry,
  with `budget.rs` (including `ChangeBudget`, the one cut of a change listing, and the sizes of a reply's parts) and
  `lane.rs` the limits every read is held to, which also holds a reply too large for one frame for the client to read in
  parts (`Lane::submit_paged` holds it, `Lane::read_part` serves `read_reply_part`; `reply_parts.rs` builds a part's
  frame and the answer for a reply no longer held; the wire is "Reading a reply in parts" in `apps/daemon/PROTOCOL.md`)
  (the upstream-lookup budgets live in `git/remote_branches.rs`). `scope.rs` resolves the project, directory and
  worktree a request works in (and a path for a host action: `resolve_project_path`, `resolve_project_directory`,
  `project_live_roots`); `changes.rs` lists the worktree's changes and `change_read.rs` reads one change for them, for
  `compare.rs` and for `commits.rs`. `report_images.rs` turns bytes it is given into a typed data URL (`data_url`),
  identifying the image type from the bytes and refusing anything else; reading the file is not its work.
  `content.rs` encodes a body for the wire; `content_search/` searches the files' contents for `search_project_content` (`mod.rs` the parallel walk with ripgrep's libraries (`ignore`, `globset`, `grep-searcher`, `grep-regex`) and the batches its matches are handed back in, `mask.rs` the file mask, `line.rs` a matching line's clipped text and UTF-16 ranges, `refusal.rs` why a pattern or a mask is refused), streamed through `lane.rs`'s `Lane::submit_stream` (an `ack`, then events carved out of the request's reservation) from `mod.rs`'s `search_content`; `live.rs` reads the live files under a scope: a whole regular file (`read_file`, and `read_resolved` for a path already resolved, which `path_links::read` uses too), a part of one (`read_range`, answering `read_file_range`, which a client copying a file reads it in parts with), and what a content search opens without following a link: a file (`open_searchable`) and the directory it is limited to (`directory_within`).
- `src/extensions/` — the extension library on disk, the skill and plugin packages Octoboard owns under `~/.octoboard/extensions/`
  (`paths::extensions_dir`; `AppState::extensions` is its `Library`) and hands to the sessions it launches without copying them
  into a project or an account's configuration: `mod.rs` the `Library` (one directory per package per version, never edited
  once stored; staging and set-aside directories cleared at start), `stage.rs` the unpacking of an import from a folder or a zip
  into a staging directory under the size and path rules (it can write a manifest generated from a marketplace's catalogue entry into the staged copy, where the plugin has none of its own), `fetch.rs` the clone of a marketplace or a plugin by the user's `git`,
  `clones.rs` the git clones kept for ten minutes so that the requests that follow on one source clone it once, `inspect.rs` the bounded search of a folder, without copying it, for the skills it holds and a marketplace catalogue,
  `manifest.rs` what a package says of itself (kind, name, description, version), `marketplace.rs` a marketplace's catalogue and
  where each plugin is fetched from (the providers' `MarketplaceFormat` says per agent whether an entry stands in for a manifest, `entry_manifest`, and which entry keys belong to the catalogue alone, `catalogue_only_keys`), `files.rs` the read-only file tree and file reads, `launch.rs` what a launch is given of
  the library (`LaunchExtensions::gather` reads the resolved packages; `for_provider` keeps what a provider's
  `Capabilities::extensions` takes and moves the skills it takes by the fallback into the skill index; it carries the launch's
  connectors, which have no files, beside the packages, and, for a provider that takes a plugin's agents or commands
  without loading plugins whole, the directories to read them from, `PluginDir`), `outcome.rs` what an agent that is asked made of them
  (`GivenExtensions`: the skills it took, what was left out and why, and the agents given on another model than theirs,
  from which come the session's skill listing and the `items_skipped` and `agent_models_unmatched` notices), and
  `built_in/` the packages shipped with the
  application (the orchestration plugin), installed at start by `coordinator/extensions/built_in.rs`. The connectors
  have their own parts here: `secrets.rs` the one interface (`Secrets`) to the connectors' secret values, one item each in the
  system's credential store (`platform::secret_store`) with only a reference in `octoboard.db`, or, where the host has no
  credential store (`secret_store::available`) or the store refuses the item, in the data directory's `secrets.json`
  (`secrets/file.rs`, `SecretFile`: owner-only, in plain text; `Secrets::clear_leftovers`, called at startup from `main.rs`,
  removes the staged copies a crashed write left), `mcp_json.rs` the one reader
  of MCP JSON (a connector's definition from a pasted text, a hub session's `create_connector` or an account's configured
  server), and `oauth.rs` with `oauth/` Octoboard as the OAuth client of a connector's remote server (discovery, client
  registration, the PKCE sign-in address, the token requests, `forward.rs` the streamable-HTTP forwarding, `live.rs` what is
  held in memory: sign-ins waiting and the connectors each launch may forward to). The MCP servers a plugin declares have
  `plugin_servers.rs`: their definitions read from a stored version, the variables they name, and a server settled with what
  the user gave it for a launch. Plugin and marketplace
  formats come from the providers' `ExtensionFormats`, never from a name in this module.
- `src/hostfs/` — host filesystem work: bounded reads, regular-file reads and appends, device/inode identity, listing,
  whole-file replacement, `json_paths.rs` (rewriting only the string literals of another program's JSON file that hold a moved path, keeping every other byte, and not writing a file with nothing to move), Trash, small entry steps (`modified`, `remove_any`, `is_same_path`), `dir_key`, and the one
  place a path is resolved against the disk (`canonical`, over `platform::names::canonical`) and compared as written
  (`lexical_key`, `lexically_within`, over `platform::names::lexical_key`); `links.rs` (`leads_into`) walks a path's
  spelling component by component, following each symbolic link by reading its target and never looking at a prefix
  the caller's judgement refuses, so a path whose links lead into a network or device place is found before that place
  is touched (`path_links/resolve.rs` is its caller), and `link_chain` lists the path and the target each link names
  on the way, as written and without following folder links (`agents/cli/install.rs` is its caller).
- `src/host_open/`, `src/path_links/` — opening the file manager, default application or terminal (every launcher is
  started by `host_open`'s `start`, which gives it the daemon's environment as `env_shell::outside_session` reads it and
  runs it through one bounded runner, and what each host's launcher is comes from `platform::open`; `host_open/native_app.rs`
  opens an agent's desktop application at a URL its scheme names); probing, reading (`read`, the one way a click on a file shows it) and opening the paths a terminal shows, and resolving the paths a session's report attaches (`mcp/tools/local_images.rs` is the second consumer of `locate`, with `joined_to`, which makes a relative path absolute at a working directory), where
  `path_links/mod.rs` holds the routes (`probe`, `read`, `locate`, `open`, `reveal`), `path_links/resolve.rs` is the one place that decides what a path names, what a link may reach
  and what is only shown rather than launched (it refuses a network or device place as written, and a link into one
  through `hostfs::links::leads_into`), and `path_links/looks.rs` holds the deadlines under which the disk is looked at
  (`PROBE_DEADLINE`, `ROOTS_DEADLINE`), the passes that run a project's roots lookup and the resolving of paths under
  them within them (`roots_within_deadline`, `reach_within_deadline`), and the test seam that stalls a look.
- `src/env_shell/` — the user's real shell environment agents are launched with (the host's login-shell snapshot from
  `platform::shell`, filtered by `snapshot.rs` using Octoboard's own markers and every descriptor's
  `inherited_session_vars`, kept under the freshness rules of `cache.rs`, which also calls the hook of `on_capture_changed` when a capture differs from the one before, and retakes an old one in the background through `retake_if_old`), and resolving a binary on it into what starts
  it (`resolve_binary`, over `platform::shell::resolve_binary`), and the proxy it names for a host (`proxy_for` in
  `proxy.rs`, which the npm registry lookup, the OpenCode Go usage reading and the update's downloads go through). A daemon started inside an agent
  session inherits that session's variables, so `session_exports.rs` lays a launch's variables over the snapshot and
  records each one it changed (and each of the descriptor's `command_environment`, which the agent's CLI sets for its
  commands) in a marker variable; `launch_env.rs` is the environment a launch runs with, which never fails for want of a snapshot (the capture the policy allows, else the last capture however old, else the daemon's own environment, with the notice that says which and why); `session_environment_with` is the entry every launch's environment goes through
  (`session_environment` is its test-only short form). `snapshot.rs`'s `outside_session` is the one reading of an
  inherited environment that stands for the user's, putting the recorded variables back as the snapshot had them and
  removing the markers (the snapshot itself, the launchers of `host_open`, the shell terminals' fallback), and
  `forget_inherited_session` applies it to the daemon's own process environment at start, in the daemon only.
- `src/self_update/` — the server form's self-update (see "Daemon updates" in `PROTOCOL.md`): `mod.rs` holds the status on
  `AppState::daemon_update`, `task.rs` the scheduled check and the work each request starts (`check_daemon_update`,
  `update_daemon`, `restart_daemon`), `check.rs` and `manifest.rs` the release manifest and, for `update --to` and `update_daemon { version }`, the release of one version
  (`find_version`: a channel manifest naming it, else the versioned release's archive with its `.sha256` and `.sig`),
  `fetch.rs` the HTTP behind the
  `Fetcher` seam, `verify.rs` (SHA-256, minisign signature, the file the signature names), `unpack.rs`, `replace.rs`
  (the atomic replacement keeping `<name>.previous`) and `install.rs` (the order of those), which `cli/update/`
  (`octoboardd update`) shares; `probe.rs` runs a build with `--version` through `processes::subprocess::run_bounded` (a new
  build has to answer it before it replaces the executable; `rollback.rs` uses it for the previous build's version);
  `rollback.rs` what going back to `<name>.previous` checks first (its version, and whether it reads the database's schema
  version, from `Store::peek_schema_version` and `Store::migration_backups`), for `update --rollback` and the fallback below;
  `successor.rs` the next daemon of a planned restart where no service manager starts it (`start_successor`, over the start the caller hands it, and `SuccessorStart`, how that start went), which falls back to the build that ran
  when the updated one does not start; `helpers.rs` the executable that the helpers of a launch run when its terminal lives in
  the daemon itself (a copy of the running build, from `holder::build::Builds`, for a daemon that updates itself); and `record.rs` (`update.lock`, `update-installed.json`, `daemon.version`, `updates/`,
  which a starting daemon clears of what a stop left in it). The cargo feature `self-update` (turned on by
  `release-linux.mjs` only) decides at start whether a daemon that follows no application on Linux offers updates at
  all; the code is compiled either way, so its tests run in every build.

### Running sessions

- `src/holder/` ([README](../../apps/daemon/src/holder/README.md)) — process holders: the `octoboardd holder` process that
  owns the PTYs of the programs the daemon starts so they outlive it (and the provider's private server a terminal
  attaches to, as its provider-neutral companion), and the daemon's side that links to them, adopts what they kept
  running and answers the helper requests they relay; `protocol.rs`, `registry.rs`, `compat.rs`, `build.rs`,
  `quit_targets.rs` (the application's quit record), `server/` and `client/`. `build.rs` copies the running build for the holders to run from, reading its bytes from the open image (`platform::proc::image_source`, `/proc/self/exe` on Linux) so that a copy made after a self-update replaced the installed file is still of the build that runs.
- `src/terminal/` — PTY processes and what clients see of them (`backend.rs` where a terminal and its program live,
  `Backend::Local` (`platform::term`'s) or `Backend::Held` (a holder's), and `start`, which production spawn sites go
  through, and `Helpers::server_host`, which picks where a launch's private server runs; `server_host.rs` where that
  server runs (`ServerHost` and `RunningServer`: open its endpoint, start it, wait for it, end it, name its process, with the provider
  saying what to run and how readiness shows; `LocalHost` has the daemon run it as a child it owns, for a terminal that
  runs in the daemon, `HeldHost` has the holder that runs the terminal start it as the terminal's companion so that it
  outlives the daemon; `FoundServer`, the server a holder lists with an adopted terminal; none for a holder that runs no
  companions, which leaves the launch its ordinary terminal); `pty.rs` `PtyCore`, the lifecycle over a terminal either
  backend started: the reader thread, input (`lock_input` takes the lock on the platform `Pty`, which every write into
  the terminal is made under), freezing, exit observation, scratch directory and crash-cleanup entry, `fan.rs` the
  output fan-out of parsed screen, replay ring and attached clients, which also keeps each client's requested size and
  applies the most recently active client's (a client may instead only watch, taking no part in the size), and tells
  every client the size at the point in the output where it changes, `Outgoing::Size`, with the first paint and a
  repaint carrying the size they were taken at (a client attaching to a live terminal starts from a first paint of the
  parsed screen, taken under the fan lock; the daemon answers the program's queries there, so the queries it answers are
  left out of what clients receive and stream offsets count the bytes delivered), and each client's flow control: a
  backlog of what is waiting for it, the count of bytes sent and not yet acknowledged (`CREDIT_WINDOW`), and a wake-up
  for its connection, which takes output through `take_output` and reports what the client has consumed through
  `acknowledge`; `push` never waits on a client, and a backlog past `BACKLOG_CAP` is replaced by a fresh paint without
  history (`Outgoing::Paint`), `queries.rs` `QueryScanner`, which cuts the program's output into plain output and the
  whole sequences of the queries the daemon may answer (and, where the terminal keeps them, the OSC 7501 support query
  and status reports), `program_status.rs` the status a program reports about itself (Program Status Protocol: a
  report's body parsed under its limits, `ProgramStatus` the records kept by id, whose root record is the program's own
  status, with `RootMove`, a move of that record to a state with the kind and message it carries, and the text that answers the support query; `keep_program_status` and `take_program_status` on `pty.rs` and
  `fan.rs` turn it on and take what was reported), `display.rs` `DisplayFacts`, the colours and cell size a client
  reports (until it does, `DisplaySeed` weighs the launch's appearance against this run's daemon-wide last report kept
  in `DisplayFallback` on `AppState`, whichever is more recent, then the colours stored by an earlier run that seed
  `DisplayFallback`, else the dark default), `activity.rs` which attached client
  was active most recently (it sent input or an explicit `activate` frame; an attach takes precedence only until a
  deadline `attach` returns, `ATTACH_CLAIM` after it), whose size the terminal takes and whose display facts the answers
  use, `ringbuf.rs` the ring, which recent output and `output_since` (the trust-dialog press in `src/session/trust/`
  reads it) read, `snapshot/` `TerminalSnapshot`, the parsed terminal (it answers queries, `answers.rs` `take_in`, which
  also keeps the status reports out of what clients receive and answers the support query, the display facts set by
  `set_display` and the colour-scheme mode 2031 included, and `take_in_allowing`, which answers or delivers only the
  queries a replay's rule admits; it flattens into a preview, serialises as the first paint, in `paint.rs`, which is
  also what an exited shell's attach and a client's repaint after falling behind send, and, once asked, reports the
  title changes the output makes after it has drawn something; `cells.rs` writes cells back as escape sequences for the
  preview and the first paint, `unexposed.rs` tracks the scroll region, cursor style and title `alacritty_terminal`
  keeps private, `save.rs` saves the terminal as the bytes that rebuild it, or says it cannot reproduce the state, which
  makes the saved screen inexact, and `unended.rs` keeps the escape sequence or UTF-8 character the output has begun and
  not ended), `saved_screen.rs` what a planned restart hands the next daemon of a terminal (`SavedScreen`, the saved
  screen, and `ReplayRule`, under which the tail kept since the handover is replayed: `save_screen`, `restore_screen`
  and `begin_replay` on `pty.rs`), titles (`title.rs` reads them off the output's own OSC 0/2 sequences, or off the
  snapshot's title changes where `TermFacts::host_renders`, with `title/from_the_parsed_screen.rs` holding the tests that
  hold the two readings to the same titles over the captures, as `testdata/titles_before_drawing/<owner>.tsv` declares them) and the spinner glyphs they start with, `reply_route.rs`
  which client's answer to a query passed through to clients reaches the program, `query_log.rs` the log of how long the
  queries an agent's host waits on took to be answered, `input_class.rs` input that is only the terminal's own protocol
  traffic, `shell/` the shell terminals of projects and workspaces).
- `src/session/` — one running agent process (`LiveSession`; `LiveSession::host_renders` says whether its titles come
  off the parsed screen's title changes and a provider's placeholder reads as an empty input box), input and
  message-write gates (`LiveSession::takes_automatic_keys` is the one check an automatic key or message goes in under;
  the daemon's own writes, a message's paste and Enter, the stash, interrupt and trust keys, are `platform::term::Input`
  values; a client's keystrokes and query replies go in raw), `term/` launch and writing a message into the process
  (through a `MessageTransport` where the launch started the provider's own server, otherwise the guarded
  bracketed-paste write (`send_message_with_id` says which way it went, a `Route`: the terminal, the server's queue, or, where the server steered it into the running turn, `Steered`; what a write is told besides its text and id is `Writing`, whether the draft grace has run out and whether the hooks saw a turn running, which the outbox passes on and a transport takes as `mid_turn`); a transport also starts the server's
  queue and says what came of it (`start_queue` gives a `QueueStart`: nothing waited, how many started, how many wait
  behind messages someone else queued, or that it could not be told); `PrivateServer`, how a launch starts that server
  through a `ServerHost`, `LaunchPlan::private_server`, with `StartedServer` and `TransportEvents`, which
  (`channel.rs`, beside `term/`, is the other `MessageTransport`: a session's extension channel, made by the launch
  where the provider declares one (`AgentProvider::extension_channel`) and no server took its place, and made again
  by the daemon that adopts the launch (`"channel"` in the terminal's meta); it hands a message to the poll of the
  helper its extension started, and again only to that helper (a poll names its helper's instance), waits a bounded
  time for the outcome, declines for the terminal where no helper
  polls, and tells the queue of a message the agent gave back, `on_returned`; the route is
  `server::callbacks::channel`, relayed by a holder as `RelayRoute::Channel`, and the script is
  `adapter::write_channel_script`)
  `register_live` attaches so a transport can retry its queue, hand over the notice that messages are held and the code
  of that notice once they went in (the state layer only broadcasts them), and end the terminal when the server dies;
  `MessageTransport::command_host`, the server's process where the agent's commands run from it, which the ledger
  reads to tell which process groups the agent ends on exit; `UncertainSubmission`, the error of a write whose acceptance is unknown, which holds the session's later messages;
  `RefusedByAgent`, the error of a message the agent's own queue refused outright, which fails that message to its
  sender, coded `message_refused`, while the queue behind it goes on, and `HeldByServer`, that of a message the server
  holds back for now; `AfterExit`, the work a launch leaves for once its process has exited: `LaunchPlan::after_exit`;
  the launch's notices, `LaunchPlan::notice` and whatever more `AgentProvider::further_launch_notices` tells of it,
  each told in its order; `tiers.rs` the tier decision of a launch (`plan_launch`: what stops every launch is asked
  first, `AgentProvider::launch_refusal` and `check_launch`, then the provider's enhanced plan, and on any failure
  there its `bare_plan` with a standing `launch_enhancements_unavailable`; a launch held at the reduced tier asks
  `AgentProvider::reduced_plan`; and `recorded_conversation`, the conversation id a launch records) with
  its tests in `tiers/tests.rs`;
  `before_scratch_removal`, what a launch and an adopted session both do once the process is reaped: stop the transport
  and run `AfterExit`; `launch_environment` builds the launch's environment through
  `env_shell::session_environment_with`, handing it the descriptor's `command_environment`), `draft.rs` (a mirror of the keys typed into the input, matching the prompts the agent reports
  submitted, with `KeyTiming`, when and what kind of keys went in, kept apart from it), `draft_hold.rs` (the release of
  the hold typed keys keep on Octoboard's messages, and the checks a message written past the draft's grace waits on,
  none of them without end: `settle_input`, `release_draft_hold`, `schedule_draft_release` on `LiveSession`),
  `draft_clear.rs` (clearing a user's draft with Ctrl-U past the grace period, so that an automatic message is written
  alone and the text handed back in a `draft_discarded` notice: `LiveSession::write_after_clearing`; a message of
  Octoboard's own that a cancel gave back (`ScreenReader::cancel_restores_held_messages`) is cleared the same way but
  queued again through `messaging::cleared_messages`, and the `message_cleared_after_cancel` notice replaces
  `draft_discarded` only where it cannot be written again; where the box
  cannot be cleared the message's wait is bounded by `UNCLEARABLE_DRAFT_WAIT`, kept per message under its queue id,
  after which the message goes into the box as it stands, the clients told in a `message_sent_with_draft` notice; a box that
  may be hidden behind a view, or a message that needs a recognised box before its first paste, is waited on for the same bound, the hidden one with the standing `message_waits_on_input` notice of `waiting_notices.rs`; `LiveSession::write_message_into_box` in `mod.rs` is
  that write, told what the box holds by `BoxIs`: read, cleared or unclearable), `unsent.rs` (the message the agent did not confirm sending, `message_not_sent`: `mark_unsent` and `notice_unsent` mark it and its notice, the hold it keeps on later messages, its one bounded submit-key retry (`retry_unsent_submit`, `SubmitRetry`, `PressedRetry`, `settle_pressed_retry`), and what a prompt reported after it makes of it, sent or left in the box as a draft found by its text (`note_left_in_box`, which a message written whole whose Enter did not take, or only in part, goes through); the order its locks are taken in is in its module doc), `waiting_notices.rs` (the standing notices that say what a message of the session's queue or the draft in its box waits on, each withdrawn when its state ends: `draft_save_unconfirmed`, `draft_restore_unconfirmed` and `typing_held`, settled from the input swap's state by `settle_draft_notices`, and `message_waits_on_input`, raised by `note_waits_on_hidden_box` and settled by `settle_waits_on_input` from what a drain pass met; the same pass tells clients which message waits, `AppState::tell_box_wait`, and `release_told_waits` ends, at a `send_waiting_message` request, the waits told of up to the message named, `AppState::release_told_waits`: that of the message that waits now at once, by `draft_clear.rs`'s `skip_box_wait`, and those behind it as their turn comes, by `take_released_wait`, all but the short one on a frame not yet drawn whole, `WaitCause::TornFrame`, and a hold on the session's input, `WaitCause::InputHold`), `composer.rs` (the user's composer requests that are more than a paste and an Enter, written through the terminal inside the draft-preserving write: a message's images, written as the message's pieces in turn (`term::terminal_pieces`: in the order the user placed them where the provider keeps a pasted image where it was pasted, `ScreenReader::keeps_pasted_images_in_place`, else its images first), each image pasted alone and waited on until the input box shows it (`ScreenReader::shows_pasted_image`), each text before an image until the box shows it whole (`paste_apart::paste_shown`), which needs a recognised box before the first paste (`Tail::needs_box_before`, `draft_clear::WaitCause::BoxBefore`), and a slash command, checked against the agent's completion before its Enter (refused as `term::CommandNotRecognised` where another command is offered, and as `term::CommandNotFound` where the agent's list says it has none of that name, the box cleared in both) with a space typed after a lone one, as a key of its own, where the provider declares it, the space only over its list read up and its Enter only once the provider reads that list closed, `ScreenReader::list_shown`), `interaction/` (what the agent asks while the session waits on the user: `mod.rs` the `InteractionReader` trait a provider reads its prompts with, the tool calls kept from the hooks, the per-session `InteractionState` and the checks of an answer; `watch.rs` the screen watch that publishes `Session.interaction` and lowers the hand once a published prompt has left, started by a hook's wait or a program's `blocked` report, and holding back a prompt typed into for a reader whose prompts cannot be read after input (`InteractionReader::prompt_unreadable_after_input`); `press.rs` pressing an answer key by key, each key chosen from the screen and gated like the trust confirmation's, or several keys as one write where the screen between them tells nothing, `NextKey::PressAll`), `input_box_clear.rs` (the run of Ctrl-U
  presses on a provider's input box, each seen on the screen before the next, which that clear and an interrupt's
  clearing of the prompt share, or the one press of a key the provider declares empties its whole box at its idle
  prompt, `ScreenReader::input_box_clearing_key`, only while the session reads at that prompt,
  `TurnReading::at_idle_prompt`), `output_pace.rs` (whether the parsed screen shows a whole frame, from the agent's
  recent output), `paste_apart.rs` (submitting a message whose Enter has to wait until the agent has taken its paste;
  `NotSubmitted`; `paste_shown`, waiting until the box shows a paste whole and settled, and `box_read`, a reading of the box's rows, which `composer.rs` waits between a message's pieces with), `scratch.rs` (the shared entry to a running session's scratch directory, `scratch_of`, and to a folder
  made under it without making the scratch directory again, `subdirectory`; `files_home`, where a session's saved images and
  attached files go: its scratch directory while it runs and its composer directory while it is interrupted; `not_running` is the refusal of a session
  with no process), `queued_files.rs` (staging images and files from scratch in the session's persistent composer directory for queued messages and Questions card answers, and copying them between sessions for transfers), `upload.rs` (something a client uploads in parts, for a link too slow to send it in one frame:
  the generic per-connection store `Uploads<B: Body>` of one `Kind`, with its parts, offsets, idle expiry and limits,
  under a daemon-wide `UploadBudget`; where the parts are kept is the family's `Body`), `pasted_image/` (an image the
  user pasted into the terminal, written as a file under the process's scratch directory (`PtyCore::scratch_dir`) for
  the agent to read by path: `mod.rs` `save` (the base64 image of the `save_pasted_image` request, answered by
  `pasted_image_saved`) and `save_bytes` (an image uploaded in parts), the formats taken (`FORMATS`, `ImageFormat`) and
  the limits (`MAX_BYTES`, `MAX_UPLOAD_BYTES`), where a saved image goes and how its name reads (`DIRECTORY`,
  `NAME_PREFIX`, `saved_name_len`), `require_saved_for`, which checks that the paths a message names are images saved
  for its session, and `ImageUploads = Uploads<Vec<u8>>`, the images uploaded in parts first, held in memory until the
  save takes them, under `AppState::pasted_image_uploads`; the wire is "Uploading a pasted image in parts" in
  `apps/daemon/PROTOCOL.md`), `attachment/` (any file a client that shares no file system with the daemon attached,
  saved under the session's scratch directory for the agent to read by path: `mod.rs` `AttachmentUploads =
  Uploads<Spool>`, whose parts go to a spool file on disk as they arrive, `save` which renames it to its name, and
  `limits()` for the snapshot, under `AppState::attachment_uploads`, and `name.rs` the safe form of the client's name
  and the numbering of a collision; the wire is "Attaching a file" in `apps/daemon/PROTOCOL.md`), `test_support.rs`
  (test-only: the running session with a scratch directory that the tests of `pasted_image`, `upload` and `attachment`
  share), `swap.rs` (the stash of the draft around a message, with the state `waiting_notices.rs` settles its standing notices from, the hold on the input while it is
  recovered, which a bound ends so that a message is not held without end, and `write_message_input_as`, the queue's
  write of a message under its id), `input_box.rs`, `dialogs.rs` (the kinds of dialog, among them `DialogKind::OwnView`
  for a view the person opened, and `DialogPattern::with_row_run` for a title row shared with the conversation), `trust/` folder-trust confirmations (`carry.rs` the
  `TrustCarrier` interface of a provider that records the trust in a per-session home; `screen.rs` is a provider's
  trust `Screen` (its first drawings, the option pressed and the others, the cursor glyph) and its `StartSignal`, how the
  agent shows its startup is behind it (a hook, its title, or its input box drawn on the parsed screen), and reads it
  off the recent output, or off the parsed screen where `TermFacts::host_renders` says the output is the host's
  repaint, `TrustState::reads_screen`; there Codex's watch ends at its composer rather than its title, and Claude Code's
  readiness, otherwise its bracketed paste after the first hook, also comes with its input box drawn after
  `SessionStart`, `on_session_start`), `interrupt/`, `title_activity.rs` (what a terminal title says about a turn), `title_status.rs` (a session's working and idle read off its terminal title where its hooks are absent and the program reports nothing, as a second source behind the program's own reports), `integration.rs` (what a launch carries of Octoboard's integration with its agent: `Integration`, the tier, the CLI version and the provider's per-launch answers a session keeps for its life, which every generic reader goes through so that a bare launch reads as a provider with none; `LaunchAnswers`, rebuilt from the terminal's meta by a daemon that adopts the launch; and `HookPresence`, whether the launch's hooks are present, due or absent), `hook_absence.rs` (the watch on a launch's hooks: one whose hook was due and did not come within a bound is read as a launch without hooks, so that its status, trust release and notices follow the program's own reports and terminal, with the standing `hooks_not_received` and `conversation_id_unknown` notices, withdrawn when a hook or an id arrives), `startup.rs` (`StartupEvidence`, what a launch's process has shown since it started, which tells an exit at start from any other, and what the launch was asked), `relaunch.rs` (what a launch one tier down repeats and remembers: `LaunchAsked`, `EarlyExitRelaunch`, the exit watcher's handoff to the operation following the launch, and `LowerTiers`, the lower tiers that stayed up per agent, program and version),
  `turn_reading.rs` (one reading of whether the agent is in a turn, from its title or reported status, the dialog
  sighting and the hooks' status, which the interrupt key, the title's cancel watch and the draft's lone-Esc timing each
  combine their own way: `LiveSession::turn_reading`, `TurnReading`), `title_interrupt.rs` (a cancel that left no other
  trace, read off the title; `arm` is the whole of a provider's record watch where the title is all it has to read a
  cancel from), `usage_limit.rs` (where the process stands with the hold on Octoboard's writes after a
  usage-limit stop: judging, held or free; per process, so a new process starts free), `wait.rs` (polling a condition,
  `wait_for`, and waiting for a session's output to go quiet, `wait_quiet`), `program_status.rs` (the session's status,
  turns and pause taken from the root status record the program reports through OSC 7501, only for an agent whose
  provider has no status integration; a `blocked` of kind `auth` counts only once it has stood for a short settle, and
  after a restore the root record the rebuilt terminal holds is taken again, reopening a turn it says is running;
  `program_status/signals.rs` is what a provider whose hooks give its status declares its reports say beside them
  (`AgentProvider::reported_signals`, `ReportedSignals`: a `blocked` record is a wait on the user, `working` straight to
  `idle` a cancelled turn, which also has the messages a provider's cancel drops queued again,
  `AppState::write_dropped_messages_again`), and `program_status/turn_message.rs` the message a provider reads for a turn from a source
  of its own (`HookInterpreter::supplies_turn_message` and `turn_message`, a `TurnMessage`), which a turn end the report
  closes waits for, up to a bound, which a test, a provider's own included, shortens with the crate-wide
  `session::shorten_turn_message_bound`; `HookInterpreter::report_msg_is_turn_message` says whether the report's own `msg`
  stands where none was supplied). Whether the reports give one launch its status is asked of the provider per launch
  (`AgentProvider::launch_has_status_integration`, kept in the launch's meta for a daemon that adopts it), and an
  `idle` reported before the turn of a launch's own prompt has started is held for a settle as the `auth` wait is; a
  `done` straight after `working` inside a turn is held for the bound `AgentProvider::reported_done_gap` declares, and
  passed over where `working` follows within it; under test that window ends on the word of a test, a provider's own
  included, through the crate-wide `LiveSession::end_reported_done_gaps`). `screen.rs` is the `ScreenReader` trait, how one provider's terminal screens,
  input box and title read, which `AgentProvider::screen` gives (`NoScreen` is the default that recognises nothing;
  `prompt_after_title_stop_ends_turn` declares whether a new prompt after a stopped title proves an interrupt landed;
  `user_action_title` is the title text a provider shows when only the user can act; `input_placeholder` the hint an
  empty input box shows; `clears_input_box_with_ctrl_u` and `collapsed_paste` what a provider's Ctrl-U does to its box
  and the placeholder it shows for a long paste; `image_placeholders` and `without_image_placeholders` how many images the box holds as attachments and the box without them, `shows_pasted_image` whether the box shows the image just pasted, by default once it counts that many placeholders, which a provider whose box can scroll earlier ones out of sight (Pi) overrides by looking for the pasted path itself, `keeps_pasted_images_in_place` whether an image pasted between texts reaches the model where it was pasted, which decides whether a message with images is written in its order or images first, `command_completion` the slash command the agent's completion offers, `writes_lone_command_with_trailing_space` whether a lone command gets a space typed after it (once its completion is looked at) because a first Enter on `/name` only takes the completion, `leading_slash_guard` what keeps a message's leading slash from running as a command, `completion_guard` what goes after a message or a command whose last word would open the agent's completion list, so that its Enter sends it, `Interrupt` how a provider's turn is interrupted (`InterruptKey`: one Esc, Esc twice, one Ctrl-C, or Ctrl-C after clearing the box), including the wording
  of messages left waiting in its own queue past a cancel; `reads_input_box` whether the reader reads its input box wherever the agent is at its prompt, which the title-read idle waits on, `input_box_screen` which `ScreenText` the box is read from, the
  screen with faint cells blanked or as drawn. `input_cursor_hint` supplies a provider's `CursorHint`
  (`src/terminal/snapshot/mod.rs`) for a coloured hint at the cursor. Claude Code's matcher lives in
  `src/adapter/claude/screen.rs`. `same_as_submitted` checks whether a prompt the provider reports sending is one
  recorded as submitted; `cancel_restores_held_messages` whether a cancel puts the messages the agent held back in its
  box; `cancel_drops_held_messages` whether a cancel can drop them, which the provider can answer otherwise for one
  launch, `AgentProvider::launch_cancel_drops_held_messages`, kept in the launch's meta for a daemon that adopts it).
  `LiveSession::screen_as` (`src/session/mod.rs`) renders the `ScreenText` requested by `input_box_screen` or
  `InteractionReader::prompt_screen`. `LiveSession::box_screen` also passes the optional `CursorHint` to the
  faint-blanked rendering, where `TerminalSnapshot::visible_text_without_hint` matches and blanks the hint from the
  same snapshot. The modules above read through the session's provider and decide how to act on each reading.
- `src/titles/` — the title a session shows, from the agent's records, the terminal title and the first prompt.
- [`src/processes/ledger/`](../../apps/daemon/src/processes/ledger/README.md) — attributing, listing, stopping, keeping
  and carrying over the processes an agent launch started, and telling which of an agent's background tasks run only a service on a listening port.
- `src/processes/` — the rest: `subprocess.rs` (running a spawned process within bounds, including `subprocess/tailed.rs`'s `run_tailed`, for a program of the user's whose output may be long and of which only the end of each stream is kept (`Tail`, `Tailed`, `TailedEnd`), a timeout or a cancel ending its whole process group, and `run_conversation_traced`, the one multi-step exchange with the process's stdin (`Conversation`, `Framing`, `Heard`), of which `run_exchange_traced` is the one-step wrapper; what a stop reaches, the signals
  and the pipe readers are `platform::proc`'s), `web_ports.rs` (which of a listed tree's listening ports serve web
  pages, by a bounded `HEAD /` probe on loopback with the answers cached per tree and port; `coordinator::processes`
  fills `ProcessTree.http_ports` from it).
- `src/platform/` — the only place OS-specific code lives, with no use of anything else in the crate, so any module may
  use it. `build_files.rs` the files a copy of a build holds beside the executable on this host (on Windows `conpty.dll`
  and the `OpenConsole.exe` of `x64/` and `arm64/`, none elsewhere) and `remove_installer_set_aside`, which `run_daemon`
  calls at start and which on Windows removes the `<file>.old-<n>` files the desktop installer's hooks moved aside of
  the executable and its companions (the suffix is shared with `apps/desktop/src-tauri/windows/installer-hooks.nsh`,
  which a test of the module reads); `descriptors.rs` (Unix) the bound of descriptor numbers a forked child closes or
  marks (`bound`, and `open_bound`, taken from the listing of open descriptors), the close of every descriptor from one
  up that the child may run (`close_from`, shared by `proc/server/parent.rs` and the PTY start in `term/unix/start.rs`)
  and the marking of them close-on-exec instead (`mark_close_on_exec_from`, which `spawn_in_background` on Unix uses);
  `cf.rs` the CoreFoundation calls the macOS parts share (a retained `Object`, strings and URLs made from text; used by
  `sleep/macos.rs` and `open/native_app.rs`); `credential_store.rs` the query that asks the host's credential store
  whether it holds an item (`presence_query`, `PresenceQuery`, `Presence`). macOS runs
  `/usr/bin/security find-generic-password -s <service> -a <account>` through the bounded command runner in
  `accounts/credential_presence.rs`. `credential_store/windows.rs` asks Credential Manager for an exact generic target.
  `credential_store/linux.rs` searches Secret Service by service and username and counts locked and unlocked
  matching paths. `secret_store.rs` is the other half, which writes, reads and removes the daemon's own items (only ones it
  names itself; the connectors' secrets, through `extensions/secrets.rs`) with `secret_store/macos.rs` (the login keychain),
  `linux.rs` (Secret Service) and `windows.rs` (Credential Manager); `available` says whether the host has a store at all
  (always on macOS and Windows; on Linux a probe of Secret Service over D-Bus); every call may wait on the store, so callers
  run it off the async runtime. Both native readers return presence alone within the same deadline and distinguish an absent
  item from a store that cannot answer; `sleep/` holding the host awake (`Hold`, `available`; macOS IOKit assertions, a Windows power request, Linux's logind
  inhibitor lock and the session bus's screen saver inhibition over `zbus`), whose answer is `HostFacts::keep_awake`;
  `proc_table/` the native reads of the system's process table (list, every pid, start time, parent and children, process group, a
  descriptor's path, sockets, also told by the process that holds them, working directory), one reader per OS, shared by the ledger's `table.rs`, `platform::proc`
  and `terminal/shell/busy.rs`; `login_session/`
  the number of the graphical login session the process runs in (`graphical`: on macOS the audit session id, higher for a
  later session; none outside one and on other hosts), which a holder writes into its registry file and a daemon compares
  with its own; `open/` the launcher commands `host_open` starts (file manager, default application,
  system terminal), chosen by an OS name so every OS's choice is tested anywhere (`terminal.rs`'s `host_launch` decides
  whether the host looks its terminal up on a shell snapshot, so business code compares no OS name), and
  the launchable file types read from `config/launchable-extensions.json` (`launchable_extensions`, shared with the desktop shell and the UI; `launched_file_extensions`, the part the host's shell launches when opened, Windows only), which `path_links`
  refuses, and `open/native_app.rs`, whether the host has an application registered for a URL scheme (macOS Launch
  Services, Windows' protocol association lookup) and the launch that opens a URL with it; `local_socket/` the owner-only listening socket with a path (a Unix-domain socket on macOS and Linux, refused
  on Windows, `AVAILABLE`): `Listener::bind_replacing_stale`, `connect` (the connect itself and every read and write
  bounded by a timeout), and `check_private_tree`, the judgement that a directory and its ancestors let nobody else
  enter or rename what is in it, which `browser::socket::bind` relies on; `owner_pipe/` the owner endpoint on Windows in
  its place, a named pipe only the daemon's user can open, named after the data directory (`name_for`), `Listener::bind`
  and `connect`, which checks the pipe's owner before a byte is sent (refused elsewhere, `AVAILABLE`);
  `listener_handover/` handing the daemon's listening TCP socket to the successor it starts itself, so that the loopback
  port is never unbound between them (Unix; Windows keeps and hands nothing, `unsupported.rs`): `Kept::of` (a
  close-on-exec duplicate of the listener, kept for the run), `Kept::listener` (a further listener on the same socket),
  `adopt` (take over the descriptor a predecessor handed over, only `HANDED_FD`, 3, and only a socket listening on
  `127.0.0.1` at the given port; a refused one is left as it is) and `hand_over_in_child`, for
  `proc::spawn_in_background` alone, which takes the optional `Kept` and puts it at descriptor 3 in the child; `fs/`
  what the host does with files: the identity that tells a file apart (with its stat from one handle and the version tag
  built on it), opening a path without a link in it (the browse boundary) or without waiting, the directory reader a
  listing walks, the permissions of what the daemon writes (private, kept, owner-only, executable, read-only, private to
  the user; `keep_private_below` also closes the data directory itself to others on Unix), reading a file only when it
  is the user's own private regular file (`read_private_file`, never through a link), the name of the account the
  process runs as (`account_name`), volume roots, the home directory, aliases to files and directories, the exclusive
  lock `try_lock_file` that `instance_lock.rs` and the Grok trust store take and the shared one `try_lock_file_shared`
  that `instance_lock::is_running` looks with, the host's scratch directories (`temp_roots`), what git runs as a hook
  (`is_hook_script`) and setting a directory's modification time (`set_dir_modified`), and what the self-update replaces
  its executable with (`directory_writable`, `sync_directory`, and `create_new_like`, the staging file made new and
  never through a link) (contract tests in `fs/contract_tests.rs` hold every host to the same behaviour), and which
  process holds a lock on a file where the host lists them (`lock_holder`, Linux's `/proc/locks`, read by
  `fs/lock_table.rs`), and what `uninstall` asks of the host (`owned_by_user`, whether a file is the running user's, and
  `user_runtime_dir`, where the user's service manager keeps what it generates); `names/` how the host spells names (a name as bytes and back, the components a client may send,
  git bytes as a path, the lexical comparison key of a path, the path style, whether a spelling reaches a network or
  device place (`reaches_network_or_device`: the Windows UNC and device namespaces, the Unix automount trees) and
  whether a link target in the device namespace is a local volume after all (`names_local_volume`, Windows only), the
  canonical path, which on Windows is the long, plain form (`std::fs::canonicalize`), so a `%TEMP%` written as an 8.3 short path, as on the CI runner, compares
  equal to its long form; the Windows rules that need no OS call are plain functions tested on every host, the rest a
  skeleton); `shell/` what the host asks of the user's shell (the login shell and the environment snapshot it gives,
  finding a binary on a `PATH` as what starts it, the command line a hook runs (and the variant that always exits 0,
  `command_line_exit_ok`), the owner-only script that holds one (`write_runnable_exit_ok` for the exit-0 form), the time
  an agent lets a command hook run (`COMMAND_HOOK_TIMEOUT_SECS`, longer on Windows, where a hook's first start of a
  launch is slow) and `FIRST_HOOK_SLOWDOWN`, the factor that gives the wait for a launch's first report the same slack
  (`messaging/write_queue.rs` applies it), the shell that runs a user's own command, the shell that runs an inline scheduled task script (`script_shell`), the git hooks' interpreter, the
  architectures of the programs the machine runs, native first (`runnable_architectures`), the installed version a
  binary reports, probed in the launch's environment, and `package_shims.rs`, where Node package managers (npm, pnpm,
  with its numbered `global\<n>` layouts taken highest first, Yarn classic, Bun, Volta) install a global package beside
  the shims they write on Windows, as plain path functions tested on every host: `shim_package` gives a `Shim`, none,
  the package's directory or an unresolved script shim); `proc/` what the host does to the processes the daemon starts
  (leading a session or a process group, the child handle that tells how an unreaped child stands, asks it to end
  politely or kills it, sweeps what it left behind and reaps it, the containment that tells one launch's processes from
  any other's and lists their members where the host can (on Windows a named job per launch, which each child holds a
  duplicated handle on so the next daemon finds it by name again; on Linux, for an agent launch
  (`Containment::for_launch`), a cgroup v2 group `cgroup.rs` makes below the cgroup of the process that starts the
  launch where that cgroup lets it, which the launch's process enters before its program runs
  (`Containment::enter_before_exec`, a hook in the child; the move just after the start, `ChildHandle::started`, is the
  fallback where the hook could not), and which the launch's end kills and removes after moving out what it is told to
  spare, and without which the launch is told by its tag alone; a held launch (`Containment::for_held_launch`) has its
  group made below the cgroup of the holder that starts its program, `Containment::place_with_host`, which joins it with
  `Containment::join_launch`, and `Containment::note_host` has the daemon look there for groups of an earlier run), a
  polite request to end or a kill sent to a process or a group, how much of a command line a program's arguments may take
  (`HOST_ARGUMENT_LIMIT`, past which the host itself starts no program: stated on Windows, none on Unix), the process
  identity and its wire form, the bounded pipe reader, the host's request to end the daemon (`shutdown_requested`), its
  planned-restart request (`restart_requested`, which `request_restart` sends: `SIGUSR1` on Unix; the command line's
  `restart` sends it only to a daemon whose key is not recorded, asking every other over loopback; on Windows there is
  no signal and `request_restart` fails as
  unsupported), whether a systemd service runs the daemon as its main process (`restarted_by_service_manager`), the
  executable it runs (`running_image`, `running_image_file` and `names_running_image`, which read the open image,
  `/proc/self/exe` on Linux, so that an update replacing the file does not change what they say; `image_of`, the same of
another process, `/proc/<pid>/exe`, on Linux alone; `image_source`, for the
  holder build copy; `self_update_host`, whether the host has a release to update to), `divert_stdout_to_stderr`
  (standard output pointed at the error output for a command that prints one answer for a program on it, `update
  --json`, returning the original one, kept close-on-exec; a no-op on Windows), whether a failure to run a
  program was its file being busy (`is_text_busy`, `ETXTBSY`), `systemd.rs` (with `systemd_stub.rs` on other Unix hosts)
  which systemd user service the daemon is the main process of (`user_service_unit`), what systemd says of a user unit
  (`unit_state`, asking `systemctl --user show`, read by `unit_state.rs`'s `UnitState`) and starting a process as a
  transient user unit of its own (`start_in_user_unit`), the watch on the application that started it (`watch_parent`),
  `spawn_in_background` (starting the daemon the command line runs in the background with its stdout and stderr, and
  stdin when asked, as pipes to the caller, and on Unix a `listener_handover::Kept` as descriptor 3 when given,
  returning its child and whether the daemon stays in its starter's job), what `start` asks of the host to keep the
  daemon running after its login (a session of its own on Unix, where every descriptor above the standard three is
  marked close-on-exec before the daemon's program runs, so that it inherits only its three standard descriptors; on
  Windows the process is created with an explicit list of inherited handles, so the daemon inherits only its three
  standard handles, with a hidden console and process group of its own and a breakaway from the starter's job, which
  where the job refuses it is created again inside the job, and a child type of its own), `start_detached` (starting a
  process that outlives the daemon, with no stdio on Unix, in a session of its own), `windows/create.rs`, the Windows
  layer that creates a process with an explicit attribute list: the attribute list and the inheritable handle copy, the
  creation with three standard handles and the output pipe that the background start and the server start share, and the
  Windows `start_detached`, which uses only the attribute list, for its parent process (no workspace or inherited handle
  and outside the daemon's jobs, by breakaway or else as a child of the desktop application's process, or with a warning
  in the job when there is none to name or a child of it cannot be created), `server.rs`, a server started as a plain
  child with no terminal (`ServerChild`: a session of its own, in a launch's containment and the crash table, waited on
  until its endpoint exists or it reports a port, ended with a polite request, a grace and a kill; what the holder's
  companions and the daemon's local servers both run as); `server/parent.rs` the Unix owner-death watcher,
  `server/windows.rs` the atomic job placement and standard-handle inheritance for a server, and `crash/`, the table
  that kills every process the daemon runs on a PTY when it goes down on an internal failure; contract tests in
  `proc/contract_tests.rs`); `term/` the terminal backend (starting a process on a PTY from a plain command description
  (`Command`, which `plain` turns into a process command for a child with no terminal), with its child handle (on Unix
  `term/unix/start.rs` starts the process itself, `portable-pty` only opening the PTY, so the child can enter its
  launch's group before its program runs; `term/unix/mod.rs` is the I/O backend); the `Pty` that is read, written,
  resized and hung up, and tells whose job its foreground is and its slave path; the daemon's own `Input` values,
  encoded as the host's terminal takes them (`vt.rs`); `TermFacts`, how the backend behaves where business code must
  know, such as its settle window; contract tests in `term/contract_tests.rs`; `term/windows.rs`'s `process_parameters`
  is the command-line, environment and working-directory encoder shared by terminal and pipe-backed server creation; on
  Windows the pseudoconsole is ConPTY, run on the bundled `conpty.dll` beside the daemon's executable when it loads,
  which starts `OpenConsole.exe` from the same directory or from a subdirectory named for the machine's native
  architecture (`x64` or `arm64`, which an x64 daemon emulated on ARM64 reads as `arm64`): each architecture's installer
  ships the `conpty.dll` of its own architecture, which its daemon loads, with an `OpenConsole.exe` in each of the two
  subdirectories (`scripts/fetch-conpty.mjs --installer --arch <arch>`), so the DLL loads `x64\OpenConsole.exe` on x64
  hardware and `arm64\OpenConsole.exe` on ARM64, natively or under emulation;
  with no DLL, or one that fails to load, the system's pseudoconsole is used (a failed load is logged as a warning), and
  a DLL that finds no `OpenConsole.exe` starts the inbox console host, which is logged as a warning); on Windows the
  output is drained after a close that races the last reader's drop, quit keys of a polite stop wait behind a bracketed
  paste being written rather than landing inside it, and a failed wait in a transfer is reported as an error; `random/`
  bytes from the host's random source; `net/` the names and addresses another computer reaches this one by (the Bonjour
  `.local` name on macOS, the host or computer name elsewhere, and the addresses of the active interfaces through
  `getifaddrs` or `GetAdaptersAddresses`, filtered and ordered in `net/mod.rs`) and `ssh_listener_port`, which reads the
  macOS Remote Login socket from launchd through a runner supplied by the caller. `policy/` reads an administrator's
  settings for a product, including the directory they keep its managed files in (`managed_dir`), a Unix program's system configuration directory under `/etc`, none on Windows
  (`system_config_dir`), and its registry policy (the Windows registry's `Policies` key; elsewhere none), read through
  `registry.rs`, the Windows-only reader of registry string values; `test_helper.rs` the test binary re-run as the
  helper process both contract suites start; `ipc/` the private channel a child of the daemon listens on for the
  daemon's connections alone (`PrivateListen` made before the child starts, which is a Unix socket in a directory only
  the user can enter (`socket`, offered where `offers_socket`) or a loopback port guarded by a token the daemon hands
  the child (`loopback`, which Windows uses); its `Address`, `Socket(path)` or `Loopback { token }`, and `Connection`,
  which connects to either and reads and writes within timeouts; Codex's session server is the user,
  `adapter/codex/transport/`, through `terminal::server_host`); `HostFacts` (os, path style, file links, whether the
  host can be held awake, and the host's words for its Trash and settings app; the snapshot's `host`) in `mod.rs`.

### Agent records, hooks, adapters and MCP

- `src/providers/` — the provider registry, the facts about each agent provider that do not depend on running it.
  `mod.rs` holds the registry (`REGISTRY`, one line per provider), `AgentId` (re-exported by `protocol`, generated for
  clients as `Agent`: a `Copy` handle on a registered provider's id that only the registry makes, so an unregistered id
  is refused when deserialized; `AgentId::ALL` lists them in registry order and each provider's file declares its own
  constant), `ProviderDescriptor` (id, names, install page, binary, layout, the markers that detect a project set up for
  it (a provider that has none of its own is allowed), inherited session marker variables, `command_environment` (what its CLI sets for the commands it runs, recorded by a launch's environment, `env_shell/`), instruction file, tool-name
  prefix and separator, ask-question tool, `Capabilities` (status
  line, reset credits, per-session trust, configuration sharing, `owned_accounts` (whether an account beyond the default
  can have a directory of its own), `login_flow` (whether the daemon can sign an account in itself; a registry test
  in `src/accounts/ops.rs` holds it to the provider handing out a `LoginFlow`, and an empty `quota_windows.kinds`,
  which means no plan quota, to it handing out no quota source), the URL scheme of its desktop application
  `native_app_scheme`, whether it ends its running commands' process groups as it exits
  `ends_command_groups_on_exit`, `helper_process_markers` (what marks an agent's own helper processes among its direct children, which the process ledger treats as the agent's internals; not sent to a client), the delivery quirks, which prompts it publishes and answers `interactions`, `message_images`, `slash_commands`, `extensions` (`ExtensionSupport`: per content kind, skills, a plugin's MCP servers, agents and commands, and whole plugins, whether the provider takes it natively per launch, through the fallback (for skills, the skill index in the role description) or not at all), `skill_mention` (`SkillMention`: the prefix with which a message names one of the agent's skills, and whether it may do so mid-message, which a client reads to offer the skills `list_session_skills` returns; none for an agent without any)), `quota_windows` (`QuotaWindowNaming`, which windows the provider has and
  what its own interface calls them), `model_display` (`ModelDisplay`, how its model ids are shown), whether other
  providers can be made compatible with it, its `settings` schema and its error and notice `codes`, and `extension_formats`: `ExtensionFormats`, the plugin manifest path and the marketplace catalogue path its agent defines, which the extension library reads whichever agent a package or marketplace is given to; `plugin_manifests()` and `marketplace_formats()` list them) and `descriptors()`
  in the registry's order. A `SettingDescriptor` declares one user setting of the provider: a choice (some choices
  needing confirmation; unset takes its `default`, and without one follows the account's own configuration), a switch (on or off by default) or a model family (a fixed choice or a `<model provider>/<family>` of the account's, a shape `model_family_of` checks), whether a
  configuration export carries it (`exported`), whether the agents' `get_settings` shows it (`shown_to_agents`), and
  which provider's configuration it makes the provider read (`compatibility_with`, which also makes the setting
  overridable: `SettingDescriptor::overridable`, asked through `ProviderDescriptor::is_overridable` and
  `overridable_settings`, is the one rule for which settings a workspace, a project or a session may hold its own value
  for); `ProviderSettings` and `SettingValue` are the values in effect, and the provider reads its own from
  `LaunchSpec.settings`. A `ProviderCode` is a code only that provider raises, named `provider.<id>.<code>` and declared
  as a `pub const` of its file; `claude.rs`, `codex.rs`, `grok.rs` and `antigravity.rs`, `copilot.rs`, `opencode.rs`, `qwen.rs` and `pi.rs` are the eight release descriptors, in registry order.
  An unreleased provider can be registered only in test and development builds with `#[cfg(any(test, debug_assertions))]`, and `test_provider.rs` is
  the provider only the tests register (its behavior is `src/adapter/test_provider.rs`, whose `TestAccounts` reads the
  account's `sign-in` and `email` files for the sign-in reading and the email, whose `server.rs` is a server its
  launch starts through the launch's host and its messages go to, and whose `extension.rs` stands in for an
  extension that opens the session's channel, each with the delivery tests of its way, and whose `TestRecords` store declares a
  feed reader and companion; it also has variants a test takes by a guard that holds on the taking thread alone:
  `config_dir_naming_parent`, `without_owned_accounts`, `without_records`, `without_own_marker`, `with_per_session_trust`, `with_tree_records`, whose `TreeRecords` store keeps each record as a tree with
  part of the conversation outside the records directory and its summary file named for the record, in a form that is not JSON, `with_row_records`, whose
  `RowStore` keeps its conversations as rows of one database file in the account directory, under ids that are not UUIDs, and lists, reads and removes
  them itself); `layout.rs` is the
  `AgentLayout` struct (where an agent keeps its files) and its lookup, with `ConfigDirVarNames` (whether the
  configuration-directory variable names the directory or its parent) and the conversions generic code goes through:
  `config_dir_export` (the variable and value for a directory, none for one the parent form cannot name),
  `config_dir_of_export`, `required_dir_name` and `records` (none for an agent that keeps no record files); each
  provider's own `LAYOUT` and the file-name
  constants only its logic uses are in its file. It is a layer of its own below `protocol`, so every layer can read a
  descriptor; `protocol/providers.rs` serves them to clients as `ProviderInfo` in `snapshot`.
- `src/hooks/` — the `HookInterpreter` trait each provider reads its hook events with. The answers ending in `_in`
  (`turn_message_in`, `turn_end_in`, `background_tasks_changes_in`, `status_in`) are what `apply.rs` asks, each given
  the `HookSession`: the session's id, its launch's scratch directory and configuration directory, and the
  interpreter's own per-session carry, `HookCarry`, which lives in the session's `LiveSession` and goes with its
  process. Each defaults to the answer that reads the payload alone (`background_tasks_changes_in`, every change one
  event makes applied in order, to the one change of `background_tasks_change`). The trait's other answers
  (including which event starts a conversation and which prompts are the agent's own completion notices or self-sent,
  whether an event announces that the
  session has started (`announces_session_start`), the agent's own session id (`agent_session_id`), and the cross-project
  guard's `edit_targets` and `deny_edit`; every default claims nothing: no subagent, no submitted prompt, no id, no
  session start, no paths read and no refusal; `past_startup`, whether an event shows the agent past its startup screens, is
  the one every interpreter answers), what is common to every
  provider's payloads, the per-session ordered queue of events, and applying an event through the session's provider's
  interpreter (`apply.rs`, which also has the provider's record store arm the record watch the interpreter asks for, and
  starts the session's own server queue when a turn is cancelled). Which launch of which session a hook event is from
  (`HookMark`, `hook_path`) is in `src/holder/protocol.rs`, beside the relay routes, since a holder relays it and the
  holder sits below this layer.
- `src/keep_awake/` — Prevent sleep: the task `main` starts that holds the host awake (through `platform::sleep`) while
  `Settings.keep_awake` is on and either `keep_awake_when` is `always` or a session is working (the UI's `sessionIsWorking`,
  kept from the session events), releases at once when that turns false, and reports whether it holds
  (`AppState::set_keep_awake_held`, the `snapshot`'s `keep_awake_held` and `keep_awake_held_updated`).
- `src/records/` — an agent's own on-disk session records, read the same way for every provider; `mod.rs` is the
  index. `store.rs` is the `RecordStore` trait each provider answers through (`AgentProvider::records`) everything that
  depends on how it names, files and writes its records, and on how it watches them (whether it recognises its record
  names, whether a missing record settles anything, the record a hook payload hints at, an inherited variable and
  search depth for an alternate records directory (`record_root_override`), unarchiving, whether a record's
  head moves during a turn, how the text a user typed reads out of a line, whether its record is a tree
  (`branching`), where its conversation's summary file is where that file is named for the record (`summary_file`; else
  the layout's one name beside the record, `AgentLayout::title_summary`) and how its content reads (`summary_in`, JSON by
  default), whether a deletion also removes what it keeps beside the records (`removes_beside_records`, naming
  `beside_records`), and whether its records are rows of a database of the agent's own rather than files (`rows`)). `rows.rs` is
  that shape: the `RowRecords` trait such a provider's store hands out, which says what an id of the agent's looks like
  (`names_conversation`) and lists an account's conversations, reads one's rows as lines and removes one by the agent's
  own means, each in the session's own account (`RowAccount`); Octoboard never writes the agent's database itself: a
  provider reads through the agent's own commands where they give what is needed, else opens the database read-only
  without disturbing the running agent, and removes a conversation only through the agent's own command; `rows::read` and `rows::remove` are what generic code
  calls, `Locator::holds_conversation` the listing of an account kept for as long as its `Locator` lives (a collector pass, a
  whole deletion call, one look of a feed), and `Hints::stir` / `stirred` the count of a
  session's hook events, which is what says a conversation may have changed: the collector (`RowReads::scan`), the feed
  (`Follower::build_rows`, `read_rows`, and `rows_step` in `coordinator/conversation_feed/follow.rs`), the history, the
  handoff package, `resumability.rs` and the deletion (`coordinator/lifecycle/record_trash.rs`) go through it for such a store and
  never look for a file, and the rows are read by the same per-line answers as a file's lines (`entries`, `fold_line`,
  `branching` through `for_each_row_on_branch`, the feed reader). `branch.rs` is the current branch of a record that is a tree, one file whose lines each name the line
  they follow: a provider's `Branching` says how its lines link (`Link`), `Leaf` is where a record read line by line
  stands and whether a new line forks off, and `on_branch`, `for_each_line_on_branch` and `read_branch_to` are the readers
  that keep that branch alone; conversation and history reading, the collector and the feed's `Follower` read a tree only
  through it. For records that reuse ordinal step indexes on rewind, `Steps` tracks where the active suffix begins.
  `history.rs` uses `RecordStore::history_step_index` to select positions before assembling the turns and
  `RecordStore::history_at` to date their messages. `locate.rs` finds the records (the hook's hint, the account directories walked, the configured alternate directory where the store declares one,
  and `record_paths` for every record of a session). Alternate directories resolve through the launch's shell snapshot
  and session working directory. An absence is conclusive only when the alternate search can also be completed.
  For a layout with no
  records directory, `records_dir()` is none and the account-relative file search has nothing to walk. `removal.rs` says which
  paths a deletion removes (the record's own, and `beside_records` for a provider that answers `removes_beside_records`), `resumability.rs` judges whether a conversation can be resumed, `witness.rs` whether a record not found proves its conversation gone (`Witnesses`, kept in memory per agent and the version a launch started, noted by the collector when a running session's record is found written by that version's launch; without a witness nothing is refused, forgotten or deleted for a missing record), `user_prompt.rs` recognises prompts the user sent (`RecordStore::is_user_prompt`) to mark a conversation no hook reported and protect unused sessions whose records may contain a conversation; `carried.rs` the record a
  switch of accounts carries and what travels with it, `switch_continue.rs` whether a relaunched session is sent a
  prompt to carry on (its text is `messaging/texts.rs`), whether its last turn stopped on the usage limit, and
  `wait_for_usage_limit`, the wait for the record to say so, used by the automatic account switch and by `messaging/usage_limit.rs`;
  `collector.rs` persists the context and other values the records show. `HookInterpreter::context_report` can add a window
  to the record's size or supply a live projection. The hook queue accepts reports from the main conversation of a
  current or reserved launch, and the collector uses them only for the matching live process.
  `collector/row_reads.rs` schedules row queries up to `blocking_pass::BLOCKING_WIDTH`, one per session.
  The collector applies available results on its regular passes while slow queries continue in the background.
  Each result belongs to the conversation, launch and observation boundary it was read for.
  The records module also holds conversation and history reading, `feed/` (the live conversation feed read from the records: `mod.rs` the `FeedReader`
  trait each provider implements to read its lines as `protocol::ConversationEntry`s (`RecordStore::feed_reader`, `reader_for`),
  `FeedOut`, the entries as they stand with what every provider shares (user or Octoboard's message, turn count, todo
  list, tool results matched to their calls, cutting what is too long), and paging; `changes.rs` a tool call's change to a
  file as the hunks of a unified diff (`FileChange` and `Hunk`, built from the shapes agents give a change in: a replaced
  text, a whole file written or deleted, a unified diff; `published` cuts them to the feed's 64 KiB budget as
  `protocol::ToolFileChange`; which tools change which file is each provider's to say; the feed fixtures' provenance is
  in `testdata/record-captures.md`); `follow.rs` the `Follower` that reads a
  conversation's earlier stretches whole once and its head and companion file (`RecordStore::feed_companion`) again as
  they grow; holds no knowledge of an agent's formats), and `watch/` (the poll mechanism every record watch runs on, `back_at_prompt`,
  putting a session back at its prompt after a watch finding, and for a failure a watch found in the record
  `end_failed_turn`, closing the turn as failed while the watch is still the session's current one, with
  `settle_failed_turn`, the pause and the return to awaiting instructions that it shares with a provider's own ending; the test-only `last_ended` and `polls_ran` are how a test on tokio's paused clock waits for a watch that stops, or lets one that goes on make a few polls); every pass over a
  record goes through `line_file.rs`.
- `src/adapter/` — the behavior of each provider behind one trait, `AgentProvider` (its descriptor, the launch plan,
  the work its own CLI does before the terminal starts (`before_launch()`, default nothing; `session::term::launch`
  calls it once the plan's environment is layered on the shell snapshot, and Claude Code's
  `claude/background_sessions.rs` stops, through `account_cli`, the background session holding a conversation being
  resumed; its fixtures are `testdata/claude_agents_*.json`, described in `testdata/claude-agents-captures.md`),
  refusing a launch nothing could do, an account that cannot be launched among them (`launch_refusal()`, and `check_launch()`, which gives that refusal or what else the check found for the user at every tier), the three launch tiers a session is planned at, from the floor up (`LaunchTier`, defined in `mod.rs`: `bare_plan()`, required, the CLI as a person would start it, a `BarePlan`; `reduced_plan()`, what the provider leaves out after the enhanced launch exited as it started, from an `EarlyExit`, none by default; `plan()`, the enhanced launch, whose error degrades to the bare one and never refuses), when the first hook is due (`first_hook_due()`, `FirstHook`), the installed version, reading the titles it shows, its hook interpreter,
  its record store, its screen reader, its accounts (`accounts()`, `AccountOps`), its model catalogue (`catalogue()`,
  `ModelCatalogue`), how its CLI is installed and updated (`cli_packaging()`, `CliPackaging`, defined in `mod.rs`, with
  its installer layouts and markers, the npm packages that ship it, and the sources of its latest version, read by
  `agents/cli/`), the version an account runs where accounts can run different versions of one install
  (`account_version()`, read through `adapter::version_for_account` at launch and by the CLI check), the prompts it shows the user while a session waits on them (`interactions()`, an `InteractionReader`, `session/interaction/`), whether its hooks and signals give its sessions their status (`has_status_integration()`; where
  not, `session/program_status.rs` takes it from the program's own reports, and where so, `reported_signals()` says what
  those reports add), its status line (`status_line()`,
  `StatusLine`, defined in `mod.rs`), how its desktop application is asked to show a conversation (`native_app()`,
  `NativeApp`, defined in `mod.rs`, with `native_app_unavailable`, the refusal it raises; implemented by
  `claude/native_app.rs` and `codex/native_app.rs`) and what it offers a provider made compatible with it
  (`compatibility_source()`, `CompatibilitySource`, defined in `mod.rs`: the MCP servers, skill directories and prompt
  files it has, what it describes of its configuration for a consumer, found in one search (`extensions()`, a
  `FoundExtensions`): skills, a `FoundSkill` each (where it was found, a `ConfigLevel`, and what of its own agent it
  relies on or why it was not read, a `Hindrance`, which the consumer judges), commands, a `FoundCommand` each (its
  text, and what is to be done to it once the arguments are known, in words for a model), and agents, those of a
  library plugin apart (`plugin_commands()`, `plugin_agents()`), each agent an `AgentDefinition` of
  `agent_definition.rs` (what it is and is limited to, its model by tier of its own agent's, in neither agent's format), and the
  instructions to read the rest of its configuration, with or without what the agent was given of it
  (`GivenNatively`), or for an agent it starts (`child_instructions()`); `LaunchSpec::compatibility_sources` holds one
  source per compatibility switch that is on, looked up with `LaunchSpec::compatibility_source(agent)` and resolved by
  `compatibility_sources_of`; each skill directory it offers is a `SkillDir`, which says whether the project
  keeps it), and the skills its agent offers a session, which a client's skill picker lists (`skills()`, empty for a
  provider that declares no `Capabilities::skill_mention`, called off the async runtime with a `SkillScope`)),
  registered by `adapter::provider(agent)` and implemented by `ClaudeProvider`, `CodexProvider` and `GrokProvider` in
  `claude/`, `codex/` and `grok/`, followed in registry order by `AntigravityProvider`, `CopilotProvider`,
  `OpenCodeProvider`, `QwenProvider` and `PiProvider` in `antigravity/`, `copilot/`, `opencode/`, `qwen/` and `pi/`
  (each provider's `hooks.rs` there is its `HookInterpreter`, and `records.rs` its `RecordStore`, with `conversation.rs`
  and `switch_continue.rs` its readings of a conversation and of how its last turn ended, `feed.rs` its `FeedReader` for
  the live conversation feed (Grok's companion file is its `updates.jsonl`; its fixtures are `testdata/feed_*.jsonl`),
  and `screen.rs` its `ScreenReader`, and `interaction.rs` its `InteractionReader` (reading its permission prompts and
  ask-the-user questions off the screen, matched to the calls its hooks reported, and choosing the keys that answer
  them; `grok/interaction_tests.rs` are Grok's tests); `claude/stash.rs` is Claude Code's
  stash keybinding gate; `claude/compatibility.rs` and `codex/compatibility.rs` (each with `compatibility.md`, the
  instruction text) are Claude Code's and Codex's `CompatibilitySource`; `claude/places.rs` finds where Claude Code
  loads skills, agents and commands from for a session (`Places`: the user's directory, the project's, the enabled
  plugins', in the order that decides a name clash, and what the settings say of its skills), for its own listing and
  for `claude/compatibility_skills.rs`, `claude/compatibility_agents.rs` and `claude/compatibility_commands.rs`, the
  skills, agents and commands its `CompatibilitySource` describes (`claude/compatibility_files.rs` is the search for
  Markdown files the last two share); `codex/commands.rs` is Codex being given commands, each a skill written in the
  session's scratch directory that joins the launch's others; `codex/given_skills.rs` puts those together, in the
  order that decides a name; `codex/agents.rs` is Codex being given agents (the role files in the session's scratch
  directory, and which are left out), with `codex/role_models.rs`, the model of a tier's family and its effort;
  `codex/compatibility_agents.rs` is the agents Codex's own `CompatibilitySource` describes; both read Codex's own
  roles through `codex/role_sources.rs`, the layers of its configuration that hold any, their tables and files and
  what of an untrusted project may be read, and `codex/role_fields.rs` says which fields a role file may hold;
  `codex/instructions.rs` words a launch's developer instructions for the room the host's command line has: the skill
  index is shortened first, then the memory and compatibility sections go to model context, given by the hooks of
  `codex/context_hook.rs` (`SessionStart`, and `SubagentStart` for what binds an agent the session's agent starts, with
  their files and the `hook-context` helper), or, without usable hooks, are cut to what names where to look;
  `claude/skills.rs` and `codex/skills.rs` are their `skills()` listings (Claude Code's skills, custom commands and
  enabled plugins' as `/name`, Codex's skill directories as `$name`; built-in commands and Codex's custom prompts are
  not listed); `claude/compatibility_consumer.rs` and `grok/compatibility_consumer.rs` are Claude Code and Grok Build
  taking a source's servers, skills and prompts, and Claude Code its agents, into their own launch (Claude Code's
  through the launch's `--mcp-config` and a plugin directory, Grok's by editing its per-session copy of `config.toml`;
  `grok/compatibility_tests.rs` is the latter's tests); `grok/agents.rs` is Grok Build being given the agents of Claude
  Code, of Codex and of the library's plugins (what the session's `config.toml` says of those Grok reads itself, and the
  plugins `claude-compat` and `codex-compat` written for the others), with `grok/agent_files.rs`, which of Claude Code's
  agent files Grok loads, `grok/agent_places.rs` and `grok/agent_plugins.rs`, which file Grok has a name from and
  which of Claude Code's plugins it loads, `grok/plugin_rules.rs`, which plugins the user or the project turns off in
  Grok or replaces, `grok/agent_decision.rs`, what follows from these for each agent,
  `grok/agent_tools.rs`, how far Grok holds an agent to its tools, and `grok/agent_models.rs`, the
  model of a tier or family and its effort; `agent_choice.rs` is what Codex and
  Grok Build share in choosing an agent's model and effort; `compatibility_offer.rs` is what those consumers share
  (translating a source's MCP servers, keeping literal secrets in environment variables,
  linking offered skill and prompt files); `claude/transcript_watch.rs` is the Claude Code rejection and interrupt
  watch, `claude/status_line.rs` its `StatusLine`, `claude/native_binary.rs` the program of a package-manager-installed Claude Code that a shim launches (the `.exe` its package names as its `claude` command, started in place of a package manager's shim on Windows), `codex/reduced.rs` what a reduced Codex launch leaves out, read from what Codex wrote as it exited, `codex/native_binary.rs` the native program of a
  package-manager-installed Codex that a shim launches (the one built for the machine's native architecture when it
  ships several, as on ARM64 Windows), `codex/rollout_watch.rs` the Codex failed-turn watch and `codex/rollout_files.rs`
  Codex's rollout file-name and segment-chain rules; `models.rs` is a provider's `ModelCatalogue`, and `accounts.rs` its
  `AccountOps` with the parts `quota.rs` (`QuotaProbe`), `login.rs` (`LoginFlow`) and `shared_config.rs` (the items it
  shares); Codex also has `home.rs` (`create_missing`, the one place a Codex home that does not exist yet is created, for a launch and for sign-in), `reset_credit.rs` (`ResetCredits`), `threads.rs` (its `ThreadRegistry`), `unarchive.rs` (its
  unarchiving of a rollout), `app_server.rs` (the app-server start and handshake every account-level use of `codex
  app-server` shares: the quota probe, reset credit, login and MCP inventory reading, which starts it with
  `CODEX_INVENTORY_APP_SERVER_ARGS`, Apps and plugins left on; a session's private server reuses only its handshake
  messages, `initialize_params` and `initialized`), `private_server.rs` (the `PrivateServerPlan` every Codex launch
  with Octoboard's additions carries as its `PrivateServer`, whatever the version: the server's overrides, the arguments of the terminal that attaches
  to it with `--remote`, the permission preset a resume applies, the skills to give, `NativeSkills`: the compatibility
  source's then the library's, with the instructions, and any context hook output, for a server that refuses them,
  and the context hooks' commands a resume trusts) and `transport/` (its
  `CodexTransport`, the session's `MessageTransport`, in `mod.rs`: identifying the session's conversation, delivering a
  message, steered into the turn the thread runs (`turn/steer`) where the write was told a turn was running
  (`mid_turn`), Octoboard's hooks and Codex both see it running and nothing waits in Codex's queue, otherwise added to
  Codex's own queue (with local images, `send_with_images`, which builds the items in the order of the message's
  pieces), loading the conversation again when Codex unloaded it, starting the queue after a cancel, and the notice that
  messages are held, `held_notice`, coded `provider.codex.messages_held`; `rpc.rs` the JSON-RPC stream, the endpoint a
  client and the terminal connect to, and `Rpc` (its stream is a `platform::ipc::Connection`); `skills.rs` giving the
  server those skills before the terminal attaches, and what Codex took of them; `server.rs` starting the server
  through the launch's `ServerHost` (the endpoint it listens on, the arguments and readiness it asks), and watching it
  exit; `CodexTransport::adopt` links to the server a holder kept running with an adopted terminal; the transport names
  no OS; `resume.rs` what a remote resume needs of the server, the trust of the generated hooks and the `thread/resume`
  that applies the permission preset), `mcp_auth.rs` (its `McpServerAuth`: `codex mcp login` and `codex mcp logout`);
  Codex, Claude Code and Grok also have `mcp_inventory.rs` (their `McpInventoryReader`: Codex's over the app server,
  Claude Code's over `claude auth status` and `claude mcp list`, Grok's over `grok mcp list` and `grok mcp doctor`,
  servers only), and Grok `trust.rs` (its `TrustCarrier`), `refusal.rs` (the option its command line refusal names, which the reduced launch leaves out; `degradation_tests.rs` are its tests from captures), `plugin_paths.rs` (pointing the user's plugin registry back at the source home after a session's process exits and before a launch, since Grok records a plugin under the session's own `GROK_HOME`, which is removed when the session ends) and `query_home.rs` (the directories of Octoboard's own that Grok's background runs, its quota reading, model listing and kick, are made against in place of an account's directory, since Grok writes into the home it runs in)); Antigravity's `home.rs` is the directory a
  launch gives its CLI in place of `~/.gemini`, Copilot's `record_watch.rs` its record watch and `login.rs` its
  device-code sign-in, Qwen's `settings.rs` and `settings_file.rs` the system settings file a launch gives it and the
  reading of a settings file, and OpenCode's `plugin.js` and Pi's `extension.js` the scripts written into a session's
  scratch directory that forward their program's events to Octoboard). Pi's extension also supplies its context
  figure and message channel. Antigravity CLI, GitHub Copilot CLI, OpenCode, Qwen Code and Pi’s `records.rs` files define their native records, and their
  `accounts.rs` files wire up account operations. Qwen Code's `login.rs` launches the Web Shell and asks Subscription or Provider key, with `subscription.rs` driving the subscription sign-in on that server and having Qwen Code select it for the account; Pi's, OpenCode's and
  Antigravity's `login.rs` use the background PTY (Pi's and OpenCode's first ask which provider to sign in to, as a choice question), and Copilot's and Antigravity's `quota.rs` supply their account
  quota probes, OpenCode's its `DirectQuota`. The [OpenCode adapter README](../../apps/daemon/src/adapter/opencode/README.md) maps the
  versioned launch, record reader, private server and the agents it is given. The shared `mod.rs` holds the launch/resume flow,
  where `LaunchPlan::first_message` is a first task the launch writes as the session's first message instead of passing it
  on the command line, and `place_first_task`, which every provider that passes the task there goes through, puts it
  there only where the launch starts no script shim (`LaunchSpec::script_launcher`, set by `session::term::launch` from
  `platform::shell::is_script_launcher` for every tier, since the shim's interpreter ends a command line at a line break)
  and its arguments still fit the host's argument budget (`fits_command_line`, measured by
  `platform::term::argument_length`; `past_host_limit` tells arguments past what the host itself takes);
  `session::term::tiers::plan_launch` sends a bare plan through it too. The shared `hooks.rs` holds the
  hook URL, command and script (the command and script name the session's key file, not the key) and the cross-project
  guard's command, script and JSON group (`guard_command`, `write_guard_script`, `add_guard_group`, whose event name is
  passed by the provider; Claude Code registers the command in its JSON hooks, Grok Build the script in its JSON hooks,
  Codex the script in its launch overrides), and `ascii_json`, which writes a hook's JSON output in ASCII so that no
  shell's code page garbles it (the guard's and Codex's context hooks'), and `account_cli.rs` the account directories,
  commands and short queries (running an agent CLI as an account, also one that leaves what it started running; a
  directory the agent's variable cannot name is the refusal `Unstartable::DirNotExportable`; `RunHome` holds an isolated
  run's directory, environment,
  cleanup and any lock; `RunHome::make_private_run_dir` creates one removed at drop. Short account queries and quota probes use the same
  account command builder with the provider’s selected home), `skills.rs` what every skills listing shares (`SkillScope`, the
  working directory, shell environment and compatibility sources a listing is made for, which `coordinator/skills.rs`
  builds; `read_front_matter`, the tolerant reading of a skill file's front matter; `children`, a directory's entries
  within a bound; `Budget`, the entries and time one walk may spend; `Listing`, each name once at its first place, sorted;
  `SKILL_FILE`), `extension_dirs.rs` what the providers that take the extension library's skills and plugins natively
  share (`skill_links`, a directory of links to the skills; `numbered_skill_links`, one for an agent that names a
  skill by its `SKILL.md` or resolved directory, with a file set in it, or another name stated, where the agent is to
  find one, a skill's own directory never written into; `skills_plugin`, those as the `skills/` of a plugin whose
  manifest lies where the provider's agent reads one; `plugins_with_manifest`; `trim_plugins`, a copy of a plugin with
  some skills or MCP servers turned off), built afresh in the session's scratch space for every launch and never in
  the library, `launch_servers.rs` the settling of the library's MCP servers a launch is given, the connectors and the
  plugins' (every value settled against the launch's environment, a connector's by its kind, plain, an environment
  reference or a secret as the credential store gave it), for a provider that writes them into a configuration of its
  own, with `claude/library_servers.rs` and `grok/library_servers.rs` where those two agents' own ways make the
  launch's servers win over the account's of the same name.
  For providers that keep their own same-name servers, `Launch::server_override_check` in `src/session/term/mod.rs`
  carries the configuration paths and offered library server names. `coordinator/extensions.rs` refreshes the results
  for the library listing through `AgentProvider::overridden_servers` and bounded blocking work. `grok/extensions.rs`
  writes Grok Build's extensions into its per-session home. `files.rs` provides bounded reads
  of the files an adapter reads (`read_text_of_owner` reads one by who owns it: inside the project, refusing a link out of it, or as the agent
  reads its own file), with `project_dirs` (the directories whose project configuration is layered) and
  `holds_a_program` (whether a file a package names as its program starts as a Windows program, not as the placeholder
  script an install step that did not run leaves; the Claude Code and OpenCode providers check it before starting that
  program in place of the package's shim),
  `user_json.rs` the reading of JSON a user wrote for an agent as that agent's CLI reads it (`parse`, `strict_text`, and
  `Takes`, the four things an agent may take beyond JSON; tests in `user_json/tests.rs`), `patch.rs` the files a
  `*** Begin Patch` patch names (`patch_targets`, for the cross-project guard of the providers whose edits come as one) and
  the change it makes to each (`patch_changes`, for the feed)
  (`codex/claude_mcp.rs` only translates a compatibility source's MCP servers into Codex's launch overrides). The
  instruction file, tool-name prefix, ask-question tool and detection markers are read from the descriptors by
  `session_tools/`, `coordinator/workspace_workdir.rs` and `agents/detect.rs`.
- `src/session_tools/` — the static description of the Octoboard MCP tools and what sessions are told of them:
  `catalogue/` the tool catalogue (`mod.rs` which tools a role sees, `tools_offered`, which also withholds the memory
  tools while memory is off, and `qualified_tool_name`, the one place that assembles a tool's name as a provider
  presents it, from the prefix, server, separator and tool; then one file per tool family, `memory.rs` among them with
  its workspace and project wording, `questions.rs` the `ask_questions` and `withdraw_questions` tools and the schemas of a question and of its fields (`question_schema`, `general_question_schema`, `field_schema`), and `schemas.rs` the shared schema builders; `extensions.rs` the extension library's tools), `role.rs` the role description (with a
  project session's memory section, which `memory_section` also gives alone, and the skill index), `skill_index.rs` the
  skill index, the fallback that lists the library's skills for an agent that takes none per launch,
  `extensions_guide.rs` and `tool_guides.rs` the guides a session reads before it uses a family of tools (the extension
  library; moving sessions, scheduled tasks and settings), which the workspace
  instruction file and the role descriptions name instead of listing the tools, held to the catalogue by tests, `workspace_instructions.rs` the hub session's instruction text (written to the
  workspace's directory by `coordinator/workspace_workdir.rs`; with its memory section), `memory_index.rs` the index of a
  memory as a session is given it at launch, which both of those embed, `page_guide.rs` the
  topics of the `page_guide` tool (the component schemas from `protocol/page_content/` and the tool-only
  image file bindings; its `forms` topic says a page takes no form and points to `ask_questions`), and `Owner` and `CALL_TIMEOUT` in `mod.rs`.
- `src/mcp/` — the MCP servers for sessions and external connectors. The session server uses the catalogue in
  `src/session_tools/`.
  - `external/` serves MCP with user authority through the loopback listener and a TLS passthrough tunnel.
    `mod.rs` owns the shared router, local approval, endpoint lifecycle and bearer checks. It shares
    local token name and secret-format validation with the CLI. `restore` runs at daemon startup and `manage`
    handles the launch-only requests admitted by `src/server/control/mod.rs`. The port setter reserves the new
    listener before saving its port. `src/protocol/remote_access.rs` defines the internet status in the private
    `external_mcp_status` reply. The issuance reply pairs the new token ID with the
    one-time secret. `manage` handles `enable_managed_external_mcp` for the desktop's single internet switch
    and `set_external_mcp_token_internet` for changes to an individual token's TLS permission.
    `src/store/external_mcp.rs` stores listener settings, profile approval and application grant digests.
    A grant can also carry one approved TLS profile identity.
    `enrollment.rs` handles device key preparation, proofs for the private authority and validated profile
    installation. `internet.rs` reads the managed profile at startup, on explicit refresh and before approval.
    It keeps the active profile with the running tunnel while a refreshed destination awaits approval.
    The tunnel terminates TLS through [`packages/mcp-device/`](../../packages/mcp-device/README.md)
    and reports signing failures separately from tunnel status. Both endpoints use the shared router in
    `mod.rs`. Its `authorize` middleware checks the app grant and applies the daemon-wide `RemoteCalls`
    admission budget to internet requests before dispatch.
    `catalogue.rs` is the explicit list of the user's tools (`CONTROL` for those that are control requests) and checks
    a call's arguments; `catalogue/parameters.rs` holds where a tool's parameters differ from the wire's (public names,
    hidden and required fields, descriptions). `tools.rs` dispatches a call, using the shared MCP reads and sending
    writes through `coordinator::handle_naming_for_connector`. `results.rs` words the answers: no control event or wire
    name reaches the caller, a change answers with what it made or changed, and URL credentials are masked.
    A cancelled connection releases its pending reads while accepted writes run to completion in their own tasks.
    `pending.rs` is the one list of what waits for the user's decision and the one place it is answered
    (`list_pending_actions`, `answer_pending_action`): session requests, folder trust, sessions' prompts and question
    sets, lent device dialogs and confirmations; `get_session` and `list_sessions` summarize it.
    `confirmations.rs` holds the calls that wait to be confirmed (in memory, each answered once, expiring),
    `confirmations/review.rs` says which calls need it and what each shows, following what the window asks about, and
    `confirmations/survey.rs` collects what a call would reach.
  - `dispatch.rs` checks and runs one call through the same coordinator and reporting functions the control socket uses.
  - `tools/` has one file per tool or small group of related tools, named for it — for example `sessions.rs`,
    `messaging.rs`, `archive.rs`, `bindings.rs`, `handoff.rs`, `transfer/` (branches and process trees), `settings.rs`,
    `claim_branches.rs` (a project session claiming branches no session is responsible for, through `session_request`
    unless `auto_approve_branch_claims` is on), `pages.rs` (report pages: `show_page` stores each revision as a new page
    through `Store::insert_page_unless_worker`. Its validator `images::content` refuses a page holding an input field, a submitter or a decision question (`holds_question`) and points to `ask_questions`. `pages/images.rs` resolves block-local
    file bindings into self-contained Markdown before storage, reading each file through `local_images.rs`'s `ImageSource`),
    `questions.rs` (`ask_questions` and `withdraw_questions`; `ask_questions` expands a question in its short form, one decision, into a choice field with an Other option, a note and a written answer at the top of the page, and a question in its general form into a top-level `section` of its fields, with the questions' conditions (`visible_when`) checked against the fields before them, stored as the fields of a page, and embeds the images each question shows, through `local_images.rs`, before `coordinator::questions` stores the set), `local_images.rs` (reading the local image files a call attaches, shared by pages and questions, with their limits: `ImageSource` reads each file, where `path_links::joined_to` starts a relative path at the session's working directory, `path_links::locate` finds it by the terminal path-link rules and `browse::live::read_resolved` reads it), `memory.rs` (the memory tools, over `coordinator::memory`; the memory is resolved from the calling session), `extensions.rs` with `extensions/` (the extension library's reads for every session and its hub-session tools).
    `connectors.rs` creates and updates connectors, and `plugin_servers.rs` updates plugin server settings. These writes go
    through `session_request` unless `auto_approve_extension_changes` is on. `sign_in.rs` handles `sign_in_connector` for
    both kinds of server through an explicit approval. It calls the coordinator's OAuth flow and follows the run's
    end for the session's outcome message.
    `account_switch.rs`, `session_model.rs`, `history.rs`, `agents.rs`, `models.rs` and `scheduled_tasks.rs` (the seven
    scheduled task tools of a hub session and a project coordinator, whose five writes go through
    `session_request` unless `auto_approve_scheduled_task_changes` is on), and the reads
    (`reads.rs`, `project_changes.rs`, `project_branches.rs`, `session_branches.rs`). `reads::session_details`
    shares session revision and progress waiting between the internal and external `get_session` tools; the external
    server passes it its `Decisions`, what waits on the user, which also wakes the wait.
    `relaunch.rs` supplies the wording of relaunch results. `project_browse.rs` resolves the project a repository
    read may touch and runs its browse request.
  - `lookup.rs` reads the arguments of a call (including the per-agent ones) and finds the records they name,
    `resolve_account` and `page_bounds` among them; `views.rs` describes a session, project or workspace back to the
    agent and holds the result fields tools share.
  - `stdio.rs` is the `mcp` mode (its `--memory` flag, set at launch while memory is on, makes it announce the memory
    tools), `connector_bridge.rs` the `connector` mode and `test_support.rs` the tests' shared fixtures.

## Dependency direction

Enforced by the test `layering_tests::every_top_level_module_depends_only_downward_or_as_listed` in
`src/layering_tests/` (`pnpm test:rust -p octoboardd layering_tests`). Its `LAYERS` and `UPWARD` constants
(`layering_tests/mod.rs`; the scanner is `layering_tests/scan.rs`) are the source of truth; the two tables below keep in
step with them. An edge that must point upward goes into `UPWARD` and the table below together, with its reason.

The rule: every top-level module sits in one layer, and a module may use its own layer and the layers below it. An edge
(a `crate::` path in production code, in a `use` or inline, from the module the file sits in to the module the path
names) may point to a higher layer only if `UPWARD` lists it, with the items of the target it covers. `state`
(`AppState` holds the live state of every module) may name the types of any module outside the entry layer (`cli`,
`server`) and their associated items (`Outbox::new`) whatever the layer; the functions and constants it reaches upward
need an item entry. The crate root's `APP_NAME` may be named by any module (`ROOT_ITEMS`). The test fails on a new
upward edge, on a module in no layer or two layers, on a layer that names a module `main.rs` does not declare, on an
item of `main.rs` that is not in `ROOT_ITEMS`, on a `.rs` file the walk of `mod` declarations from `main.rs` does not
reach (it would go unchecked), on an `UPWARD` entry that is not an upward edge between layered modules, and on a stale
entry that no production code uses any more. Test code is not scanned: a file reached only through a `#[cfg(test)]`
module, a file under `#![cfg(test)]`, and any item, variant, match arm, field or statement under a `cfg` predicate that
holds only in tests (`cfg(test)`, `cfg(all(test, …))`, `cfg(any(test, all(test, …)))`) are left out. The scan is
lexical: comments and literals are blanked; a name a `use` brings in is followed through the file, but a child module's
`use super::*` inheriting a parent's import is not; a glob import counts as the import of its module; what a macro
expands to is not seen; a module's file is found only as `<name>.rs` or `<name>/mod.rs` and `#[path = …]` is not
followed, so a `#[path]` module's file is reported as unreached and fails the test on every OS (a per-host alternative
is declared `mod x_stub;` and renamed with `use x_stub as x;` under `cfg` instead, as the failure says); methods and
fields reached through a value are not paths and are not seen, so an entry for a type admits everything the type
exposes; and a test-only field of a tuple struct or variant whose type holds a comma inside angle brackets
(`HashMap<K, V>`) is cut short at that comma, so the rest of its type is read as production code, which can only add an
edge, never hide one.

`platform` is a foundation module that uses nothing else in the crate: the same test fails on an edge from it to any other
top-level module or to an item of the crate root, whatever the layer of the target. The OS-token rule below reads the
same scan.

### Layers, lowest first

| Layer | Modules |
|---|---|
| foundation | `authority`, `blocking_pass`, `interface_language`, `loopback`, `platform`, `request_body`, `request_guard`, `text`, `time`, `wire_path` |
| providers | `providers` |
| wire | `protocol` |
| host | `browser`, `connection_details`, `env_shell`, `git`, `holder`, `host_open`, `hostfs`, `http_client`, `instance_lock`, `key_file`, `log_file`, `owner_key`, `owner_record`, `paths`, `processes`, `sign_in_callback` |
| storage | `git_workflow`, `store` |
| state | `state` |
| workspace | `branch_cleanup`, `branch_origin`, `browse`, `extensions`, `host_tools`, `path_links`, `project_git`, `removal_safety`, `revert_gate`, `self_update`, `terminal` |
| agent sessions | `accounts`, `adapter`, `agents`, `cross_project_guard`, `handoff`, `hooks`, `keep_awake`, `messaging`, `records`, `session`, `session_git_hooks`, `session_tools`, `titles` |
| control | `config_document`, `coordinator`, `mcp`, `session_request` |
| entry | `cli`, `server` |

### Allowed upward edges

| From | To | Covers | Why |
|---|---|---|---|
| `state` | `accounts` | `shared_config::in_use`, `shared_config::runs_under`, `shared_config::sharing_in_progress` | the sharing locks and claims `AppState` holds decide what an account's sharing change covers by `shared_config`'s own rules, and refuse with its error |
| `state` | `handoff` | `package_file::remove_in` | forgetting a session removes its handoff package; `remove_in` is std-only file work |
| `state` | `project_git` | `header::apply_header` | the git status `AppState` holds takes a fresh header the way `project_git` reads it |
| `state` | `titles` | `project_names`, `resolve` | a session's title is resolved where `AppState` publishes it |
| `messaging` | `coordinator` | `lifecycle::archive_finished`, `lifecycle::Finish`, `lifecycle::Finished`, `lifecycle::Unfinished`, `lifecycle::unfinished`, `composer::after_drain` | `messaging::reporting` archives a session that reported it is done, and checks beforehand that it may be, through the coordinator's archive of a finished session; a drain of a session's queue (`AppState::flush_outbox`) has the coordinator send what its composer queue can send now |

### OS-specific tokens

Enforced by the test `layering_tests::os_tokens_appear_only_in_the_platform_layer` (the check is
`layering_tests/os_tokens.rs`, the scan is the same `layering_tests/scan.rs` pass, so "production code" means exactly
what it means for the dependency rule). The test fails on an OS-specific token anywhere in production code outside
`src/platform/`, and its failure names the way out: the site moves behind a platform function, and business code
branches on a declared fact instead (`docs/standards/daemon-processes-and-io.md`, "Platform differences"). The tokens,
by the kind name the test reports:

| Kind | Token |
|---|---|
| `libc` | a path starting with `libc::`, in a `use` or inline |
| `windows_sys` | a path starting with `windows_sys::` |
| `portable_pty` | a path starting with `portable_pty::`, the Unix PTY backend's crate |
| `tokio::signal` | a path through `tokio::signal::unix` or `tokio::signal::windows` (the portable `tokio::signal::ctrl_c` is not one) |
| `std::os` | any path through `std::os`, including `use std::os::unix::…` and an `os::…` inside a `use std::{…}` group |
| `cfg(os)` | a `cfg` predicate naming `target_os`, `unix` or `windows`, at any nesting (`all`, `any`, `not`), in `#[cfg(…)]`, `#![cfg(…)]`, the predicate of `#[cfg_attr(…)]` and `cfg!(…)` |
| `/bin/sh` | the text `/bin/sh` inside a string literal (the scan blanks literals but marks this one) |
| `mode bits` | an octal literal (`0o…`), `set_mode(…)`, `from_mode(…)`, `.mode(…)` with an argument, and `permissions().mode()` |
| `symlink` | the identifiers `symlink`, `symlink_file` and `symlink_dir`; `symlink_metadata`, `is_symlink` and `read_link` are portable and not listed |
| `canonicalize` | the identifier `canonicalize`, so `std::fs::canonicalize` and `Path::canonicalize` alike: one OS call |

The scan is lexical, like the dependency rule's: comments and literal contents are blanked (a `/bin/sh` in a comment
does not count); a macro's expansion is not seen; and a bare `metadata.mode()` with no arguments is not a site by
itself, because `alacritty_terminal`'s `Term::mode()` has the same shape, but the octal mask it is read with is one.
Test code is exempt, exactly as for the dependency rule.

The test has no allow-list: a site outside `platform` fails with its `file:line` and token.

## Source rules

Tests in `src/layering_tests/` (the checks are `layering_tests/source_rules.rs`) that read every `.rs` file under `src`,
test sources included, with comments removed and string literals kept (the shell scripts tests run are literals). Each
names the sanctioned place for what it bans and has no allow-list of sites; a violation fails with its `file:line`,
why the rule holds and the sanctioned form.

- `a_window_change_trap_is_written_only_in_the_test_support_helper`: a shell `trap` for `WINCH` (the word on a line
  after `trap `, as in a script a test runs) appears only in `test_support/resize.rs`; a mention of `SIGWINCH` in Rust
  code is not one and passes. A script reports a size with `test_support::resize::reports_size`: Bash 5 loses a resize
  that arrives while a working trap runs.
- `a_process_is_ended_on_windows_only_where_it_is_then_waited_for`: `TerminateProcess(` is called only in
  `platform/proc/windows.rs` and `platform/proc/crash/windows.rs`, the paths of `platform::proc` that then wait for the
  handle to be signalled.
- `a_temporary_file_is_named_after_the_whole_name_of_the_file_it_becomes`: no `with_extension("partial")`, `"tmp"`,
  `"temp"`, `"new"`, `"staging"` and no `with_extension` given the process id; a temporary file beside `path` is
  `platform::names::with_suffix(path, ".partial")`, so `starter.plain` and `starter.background` never share one.

## Where new code goes

Where a file goes. The rules the code in it follows are in the convention docs, which the bullets point to; the index of
them is `docs/README.md`, "Coding conventions".

- A new control-socket request: its types in `src/protocol/` (and `PROTOCOL.md`), its handler under `src/coordinator/`
  reached from the dispatcher in `mod.rs`; a request that works on state one connection holds (an upload, a held browse
  reply) is served by `src/server/control/` instead (the upload requests of both families in `uploads.rs`), and the
  coordinator's arm for it only refuses; regenerate `packages/ui/src/protocol.generated.ts` and the schema in
  `contracts/protocol/` with `OCTOBOARD_WRITE_BINDINGS=1 pnpm test:rust -p octoboardd bindings` and
  `... protocol::schema` (the same tests fail while either is stale), and follow
  `docs/standards/protocol-and-contracts.md`, "Wire types and generated files" and "The envelope and field
  conventions". The body of an HTTP route that only the daemon's own subcommands read (`POST /restart-check`,
  `POST /revert-gate/:session`, `POST /git-ref/:session`) is defined in the module that handles it, without the `TS` and
  `JsonSchema` derives, and is documented in `apps/daemon/PROTOCOL.md`.
  `src/mcp/external/catalogue.rs` embeds `contracts/protocol/control-input.schema.json` at compile time for tools backed
  by control requests. After regenerating that schema, use a separate `pnpm test:rust -p octoboardd mcp::external`
  invocation to check `tools/list` with the updated inputs.
- A new tool of the external MCP server (`src/mcp/external/`): one that changes something is a control request first,
  listed by its `type` in `CONTROL` of `catalogue.rs`, with its parameters described, and its wire fields hidden or
  renamed, in `catalogue/parameters.rs` (`tests/catalogue.rs` holds every wire field to shown or hidden and every
  parameter to a description), and what it acts on named in `results::Effect::of`. A tool of the server's own is added
  to `catalogue()` with an arm in `tools.rs`. Answering something that waits on the user is no tool of its own but a
  kind in `pending.rs`, in both `list` and `answer`; a source that changes without an event `read` watches needs its
  wake-up there and in `Watch`.
- An operation the window confirms, offered as an external tool: add it to `needs_review` and to `review` in
  `src/mcp/external/confirmations/review.rs`, collecting what it reaches in `survey.rs` as facts a later review is
  compared by, refusing through the coordinator's check-only functions (see "Shared entry points") rather than
  repeating their rules, and saying "confirmation first" in its `CONTROL` description
  (`every_tool_that_can_ask_for_confirmation_says_so`).
- A new code the daemon names a failure or notice by: a `pub const` of the matching module in `src/protocol/codes.rs`
  (the only place a core `Code` is made); a code only one provider raises is a `ProviderCode` const in
  `src/providers/<id>.rs`, listed in that descriptor's `codes`. The UI's record and wording go in the same change (the
  UI's side: the UI structure doc). The rules, including store code's `Result`, are in
  `docs/standards/error-codes.md`, "Daemon codes" and "Provider codes".
- Adding or updating an agent: P10 "Terminal first" (`docs/standards/principles.md`) applies: no version gate, enhancements degrade individually, and a launch notice tells the user what is unavailable. In code that is: the provider's `bare_plan` (required, the CLI as a person would start it), `launch_refusal` or `check_launch` only for what a plain terminal would fail at too, `plan` returning an error (never a refusal) where an enhancement cannot be prepared, `reduced_plan` where a release may refuse part of the enhanced launch, `first_hook_due` where its hooks come, `further_launch_notices` for more to tell of one launch, and `ScreenReader::reads_input_box` where its title-read idle can rely on its box; the tier decision itself stays in `src/session/term/tiers.rs`, the early-exit relaunch in `src/coordinator/early_exit.rs`, and generic code reads a launch's answers through `src/session/integration.rs`, never the provider directly.
- A new provider: its descriptor in `src/providers/<id>.rs` and its behavior in `src/adapter/<id>/`, plus one line in
  each registry (`REGISTRY` in `src/providers/mod.rs`, `PROVIDERS` in `src/adapter/mod.rs`); everything keyed by
  provider (`protocol::PerAgent`, the store's per-provider tables) covers the new one without a change, and the UI adds
  its presentation module (see the UI structure doc). The rule is in `docs/standards/provider-neutral-core.md`,
  "General principles".
- A per-agent difference the code has no capability or interface method for yet: a fact (a yes/no or small value) is a
  field of `Capabilities`, or of the descriptor beside the other facts, in `src/providers/mod.rs`, with a doc comment
  saying what it means, set in every provider's `DESCRIPTOR` (the compiler lists the ones missed), and read by generic
  code as `agent.descriptor().capabilities.<field>`; a fact many places want goes on the descriptor, not in one adapter,
  so the UI can read what the daemon serves. A behaviour is a method of `AgentProvider` (`src/adapter/mod.rs`) or of the
  trait it hands out for that kind of thing (`HookInterpreter`, `ScreenReader`, `RecordStore`, `AccountOps`,
  `ModelCatalogue`, `StatusLine`, `CompatibilitySource`, `TrustCarrier`), with a default that claims nothing,
  implemented in each `src/adapter/<id>/` that has the behaviour and called on `adapter::provider(agent)`. Its test goes
  through the test provider (`src/adapter/test_provider.rs`, `src/providers/test_provider.rs`), which declares the
  capability or overrides the method.
- A new setting of one provider: declared in the provider's descriptor (`settings`) and read by the provider from
  `LaunchSpec.settings`; the store (`src/store/provider_settings.rs`), the wire (`provider_settings`,
  `set_provider_setting`), the configuration document, the MCP `get_settings` tool and the UI's provider settings read
  the declaration (the rule: `docs/standards/provider-neutral-core.md`, "Daemon"). A switch that declares
  `compatibility_with` is also held per workspace, project and session, validated and shown from the same declaration.
- A new provider's live conversation feed: a `FeedReader` in `src/adapter/<id>/feed.rs`, returned by its `RecordStore::feed_reader` (and
  `feed_companion` when the agent writes what it is still producing to a file beside the record); the generic code in
  `src/records/feed/`, `src/state/conversation_feeds.rs` and `src/coordinator/conversation_feed.rs` never branches on the
  agent. A new kind of entry is a type in `src/protocol/conversation.rs`. Which of an agent's tools changes which file, and
  in which of the shapes `src/records/feed/changes.rs` builds a `FileChange` from, is the provider's feed reader to say.
- A provider's reading of its prompts to the user (permission prompts, ask-the-user questions), and the keys that answer them: an `InteractionReader` in `src/adapter/<id>/interaction.rs`, returned by `AgentProvider::interactions` and enabled by the descriptor's `Capabilities::interactions`; the publishing, the answer's checks and the key pressing in `src/session/interaction/` never branch on the agent. Likewise images in a message and slash commands: the descriptor's `message_images` and `slash_commands`, with the box and completion readings in the provider's `ScreenReader`; the writing is `src/session/composer.rs`.
- A change to what Octoboard's memory holds or how an entry is checked: `src/coordinator/memory.rs` (the rules and the
  operations every caller shares), its rows in `src/store/memory.rs` and its wire types in `src/protocol/memory.rs`; the
  sessions' tools are `src/mcp/tools/memory.rs` over the catalogue's `memory.rs`. The save tool takes the creator
  session from the caller and passes it with the create target. The optional creator is in both `MemoryEntry`
  and `MemoryIndexEntry` for the clients' detail and list actions. The text a session is told is in
  `src/session_tools/workspace_instructions.rs`, `role.rs` and `memory_index.rs`.
- A change to the extension library or to what a launch is given of it: the files and records are `src/extensions/` and
  `src/store/extensions.rs`, the requests `src/coordinator/extensions.rs` (marketplaces in `extensions/marketplaces.rs`, reading a source in `extensions/source.rs`, importing skills out of one in `extensions/skills.rs`) and
  `extension_rules.rs`, the tools `src/mcp/tools/extensions.rs` over the catalogue's `extensions.rs`, with the guide
  `src/session_tools/extensions_guide.rs`. How an agent receives the packages is the provider's: its
  `Capabilities::extensions` and `extension_formats` in `src/providers/<id>.rs`, and its way in in `src/adapter/<id>/`, over the
  helpers `src/adapter/extension_dirs.rs` and `launch_servers.rs`; generic code hands every provider the same
  `LaunchSpec::extensions` and branches on the declared support, never on which agent it is. A new file the library or an
  adapter writes is listed in `src/registered_writes.json`.
- A change to connectors (the library's standalone MCP servers): the record and its rules are
  `src/store/extensions.rs` and `src/protocol/extensions.rs`, the requests `src/coordinator/extensions/connectors.rs` and
  `connectors/` (`parse.rs`, `sign_in.rs`, `forward.rs`, `clean_up.rs`), the tools `src/mcp/tools/extensions/connectors.rs`
  and `src/mcp/tools/extensions/sign_in.rs`, the secrets `src/extensions/secrets.rs` over `src/platform/secret_store.rs` and the fallback file `src/extensions/secrets/file.rs`, the OAuth client `src/extensions/oauth.rs`, and how
  a launch is given them `src/extensions/launch.rs` with `src/adapter/launch_servers.rs` and the providers' own parts. The MCP
  servers a plugin declares follow the same rules for what the user gave them: `src/store/plugin_servers.rs`,
  `src/extensions/plugin_servers.rs`, `src/coordinator/extensions/plugin_servers.rs` and the tool
  `src/mcp/tools/extensions/plugin_servers.rs`; the connection test of either kind is `src/coordinator/extensions/connection_test.rs`. A rule
  on a connector's field is held in the daemon, the UI and the iOS app by `testdata/connector_field_cases.json`. A secret's value
  is never in a database column, a wire type, a tool's result or a configuration document: only a reference to the credential
  store's item (or the secrets file's entry), and whether it is set.
- A new internal session MCP tool: the catalogue in `src/session_tools/catalogue/`, its dispatch in `src/mcp/dispatch.rs` and the tool in
  a file of `src/mcp/tools/` (the rules: `docs/standards/protocol-and-contracts.md`, "MCP tools and the MCP
  contract").
- A new kind of report-page component: a type and a row of `KINDS` in `src/protocol/page_content/` (with its arms in
  the accessors of `Component` and, for an input field or a submitter, in `rules.rs`; an input field is also a row of `INPUT_KINDS`, which makes it a field type of `ask_questions`), and a topic entry in
  `src/session_tools/page_guide.rs`; the UI's renderer registry fails type checking until it has its renderer (see the
  UI structure doc).
- A new table or column: `SCHEMA` in `src/store/schema.rs`, in the file of its table family, and, for each released
  version, `src/store/schema/v{N}.sql` with its step in `MIGRATIONS` (the migration tests build a database from every
  past one); when each is touched is in `docs/standards/protocol-and-contracts.md`, "Versions and compatibility", and
  where per-provider data goes in its "Store schema". A plain boolean application setting is one line of the
  `bool_settings!` table (`src/store/settings.rs`). A database at an older version is backed up as
  `octoboard.db.pre-v{N}` and migrated; `PRAGMA application_id` marks Octoboard's databases.
- State derived at run time from sessions, claims and processes: on `AppState` (`src/state/`), not in a stored record
  (which state may live there is in `docs/standards/daemon.md`, "State").
- A setting in the configuration document: an application setting is a field of `DocumentSettings`
  (`src/protocol/configuration.rs`), filled in `config_document/export.rs` and inspected and applied in
  `config_document/import/mod.rs`; an Agent accounts setting is in `DocumentAgentSettings` and `InspectedAgentSettings`
  (`config_document/import/accounts.rs`), never in `DocumentSettings` (the rules: `docs/standards/protocol-and-contracts.md`,
  "The configuration document").
- A record that a form edits (the settings, a workspace, a project, an account in the settings): versioned in
  `src/state/field_versions/` (paths in `paths.rs`) and `src/state/field_versions.rs` (the guarded write and the
  publishers `AppState::publish_settings`, `publish_workspace` and `publish_project`); the rules for publishing it and for
  a new field are in `docs/standards/protocol-and-contracts.md`, "The envelope and field conventions".
- What is specific to one provider lives in the provider: its descriptor (`src/providers/<id>.rs`) for its facts and
  declared capabilities, and its behavior (`src/adapter/<id>/`), including its accounts (quota, sign-in, reset credits,
  shared configuration, thread registry), model catalogue, status line and trust carrying. What generic code may and may
  not do about it is in `docs/standards/provider-neutral-core.md`.
- A new agent: its per-agent code lives only in its descriptor (`src/providers/<id>.rs`), its adapter directory
  (`src/adapter/<id>/`) and, in the UI, its presentation module (see the UI structure doc); its test data is the captures
  and notes under `testdata/` named for it (`<id>_*.bin`, `<id>-captures.md`) and its rows in
  `testdata/titles_before_drawing/<owner>.tsv`. Registering it is one line in `REGISTRY` (`src/providers/mod.rs`), one in
  the adapter registry (`src/adapter/mod.rs`) and one entry in `VOCABULARY` of `scripts/verify/provider-neutral.mjs`;
  a provider not yet released carries `#[cfg(any(test, debug_assertions))]` on its module declarations and registry
  lines. What differs per agent that generic code has to act on is a method of a provider trait or a declared descriptor
  field (a trust screen and its `StartSignal`, an `InterruptKey`, `HookInterpreter::past_startup`,
  `LaunchPlan::first_message`, `AccountOps::sign_in_state` for an account with no plan quota), never a branch on the id.
  A test of that behavior takes the test provider through the switches in `src/test_support/test_provider.rs`
  (`declaring_trust_screen`, `declaring_interrupt`, `declaring_hooks`, `declaring_screen`,
  `declaring_reported_signals`, and for the tiers `declaring_failing_plan`, `declaring_launch_refusal`, `declaring_reduced_plan`, `declaring_first_hook`, `declaring_launch_version` and `declaring_checked_notices`) or the capability variants in
  `src/providers/test_provider.rs` (such as `with_per_session_trust`).
- Tests sit beside the code they test (`tests.rs`, `*_tests.rs`); shared fixtures come from `src/test_support/`
  (`mod.rs` re-exports `scratch.rs`, `app.rs`, `stand_in.rs`, `processes.rs`, `git.rs` for repositories, `sessions.rs`,
  `owner_team.rs`, `screens.rs` for the terminal screens of a usage limit, `file_lock.rs` for taking a file lock whose
  holder has just let go, `composer_agent.rs` (Unix only) for a stand-in
  agent that draws the test provider's input box and logs what it is given, and `port_probe.rs`, the
  daemon's own probe of a session's listening ports as it reaches a test's loopback stand-in (`accept_past_probes`,
  `accept_from`, `assert_only_probes_connected`), and `test_provider.rs`, the switches that
  have the test-only provider declare a trust screen, an interrupt key, a hook interpreter, a screen reader or reported
  signals of a test's own on the test's thread, which also holds `code_of` and `param_of`, the code and a param of a coded error), and `src/test_support/clock.rs` holds the helpers for a clock (`tasks_idle` and
  `runtime_settled`/`runtime_advanced` on a paused tokio clock, `next_millisecond` for the named wait on the wall
  clock). How tests are written is in `docs/standards/tests.md`, "Where tests sit", "Time in tests" and "Daemon
  tests".

## Shared entry points

New code uses these rather than a second implementation (`docs/standards/principles.md`, P2). None is enforced by a
check unless stated. The rows are the helper list; the rules that go beyond "use it" are in the convention docs
(`docs/standards/daemon.md`, "Modules and entry points", and `docs/standards/daemon-processes-and-io.md`) and in the
helpers' doc comments.

| Need | Entry point |
|---|---|
| Run `git` in a user's repository or against their remote | `src/git/run.rs`: a family's `Runner` (`UserGit` with the call site's `Policy` and `Limits`; `read`, `write`, and `write_remote` for a command that may reach a remote) and `GitError`, the one error type. A command that reaches a remote is built with `remote_command` (`src/git/env.rs`). The user's `git` comes from `HostTools::get().git_for(Pace)` (`src/host_tools.rs`; `Pace::Person` or `Pace::Scheduled`). A project's own repository goes through `project_git::project_git(state, pace)`. Browse reads use `IsolatedGit` (`src/git/isolated.rs`) from `isolated_git` or, for a browse request carrying `asked_by_person`, `isolated_git_per_request`. The revert gate's own `src/revert_gate/git.rs`, which runs inside the user's hook, is not run through it (the rules: `docs/standards/daemon-processes-and-io.md`, "Git from the daemon") |
| Change or end a terminal, or remove what one works in, from an operation a planned stop must not interleave with | `AppState::admit_change` (`src/state/handover_barrier.rs`); once the barrier is raised it refuses with `daemon_shutting_down` |
| Fetch a short text answer over HTTPS (a version lookup, a vendor's documented usage endpoint) | `http_client::get_text` with its `Get` (`src/http_client.rs`); the release download of the self-update has its own fetcher (`src/self_update/fetch.rs`) |
| Replace a file whole | `hostfs::replace::replace_file` (`src/hostfs/replace.rs`) |
| Read from the disk within a bound | `hostfs::read_bounded` (with cancel), `read_regular` / `open_regular` for files the project does not own (`src/hostfs/mod.rs`); a project's files go through `browse::live` |
| Read an agent's record | `src/records/line_file.rs`, the bounded line reader (also what record watches use) |
| Read a conversation an agent keeps as rows of its own database, tell whether its account holds it, or remove it | `RecordStore::rows` and `RowRecords` (`src/records/rows.rs`) for the provider's side; `rows::read`, `rows::remove`, `Locator::holds_conversation` and `Hints::stirred` for generic code, which never opens the database and reads again only when the session's events say so |
| Read a record that is a tree (lines that each name the line they follow) as its current branch | `RecordStore::branching` and `Branching` for how a provider's lines link; `for_each_line_on_branch`, `read_branch_to`, `on_branch` and `Leaf` (`src/records/branch.rs`), which generic code goes through instead of reading such a record top to bottom |
| Tell directories apart; move to Trash | `src/hostfs/identity.rs` (device and inode); `hostfs::trash::move_to_trash` under `src/removal_safety/`'s rules; account directories by `hostfs::dir_key` |
| List every process id | `platform::proc_table::pids::all` (only `platform::proc::crash` keeps its own listing, which must not allocate) |
| Run a spawned process within bounds | `src/processes/subprocess.rs` (`run_bounded`, `run_exchange`, `Bounds`; `run_conversation_traced`, which `run_exchange_traced` wraps, for a conversation whose input is written in steps (`Conversation`), each later step once the caller's listener hears the answer it waits for (`Heard::Next`), over lines or `Content-Length` framing (`Framing`); `run_to_file` for a command that is to outlive the daemon, its output going to a file rather than a pipe; `run_tailed` for a user's program whose output is not to fail the run by its length, keeping the tail of each stream and ending the process group at a timeout or a cancel) |
| Run text or a file the user wrote as a program (a scheduled task's script) | `src/coordinator/scheduled_tasks/script.rs` over `platform::shell::script_shell` (the shell that runs inline text) and `processes::subprocess::run_tailed`; the result block a session is told is `messaging::script_result::prompt_with_result` |
| Run an agent's CLI for an account in the background, on pipes or on a pseudo-terminal of its own | `accounts::background_cli` (`Process`; `TerminalProcess` for a CLI that asks only a terminal) |
| Ask whether the host's credential store holds an item, never reading it | `accounts::credential_presence::item_present` (the host's query is `platform::credential_store`) |
| Keep, read or remove a secret of the daemon's own in the host's credential store | `extensions::Secrets` (`src/extensions/secrets.rs`) for a connector's secrets, over `platform::secret_store` (`src/platform/secret_store.rs`) and, where the host has no store or it refuses, the secrets file (`src/extensions/secrets/file.rs`; built by `AppState::new` from the path it is given, `paths::secrets_path` live), never `credential_store` or `credential_presence`, which only ask whether an agent's item is there; calls wait on the store, so they run off the async runtime; a test build's `Secrets` is a store in memory |
| Read MCP servers written as MCP JSON as connector definitions | `extensions::mcp_json` (`src/extensions/mcp_json.rs`), the one reader: `parse_mcp_json`, the workspace tool `create_connector` and an account server's copy all go through it |
| Complete a sign-in whose browser ran on another computer, from the callback address the user pasted; read the loopback callback a sign-in page names | `src/sign_in_callback.rs` (`submit`, `no_callback`, `loopback_callback_in`), the one place for it: an account's login (`accounts::login`) and a connector's sign-in (`coordinator::extensions`, `connectors/sign_in.rs`) both call it and never request the pasted address themselves |
| Sign in to a connector's remote server, or send its messages on with the token | `extensions::oauth` (`src/extensions/oauth.rs`, `oauth/forward.rs`) for the protocol and `coordinator::extensions` (`connectors/sign_in.rs`, `connectors/forward.rs`) for the requests; a launch gives an agent the bridge `octoboardd connector` instead of the server, never the token |
| Lead a session, signal a process or a group, sweep a session; wait for the host's request to end the daemon, watch the application's process; tell a launch's processes apart (`Containment`) and stop or kill a child (`ChildHandle`) | `platform::proc` |
| Listen on a private channel for a child process, and connect to it | `platform::ipc` (`PrivateListen`, `Address`, `Connection`); the caller owns what travels over it (Codex's is `src/adapter/codex/transport/`); a provider's private server for a launch goes through `terminal::server_host`, which makes the `PrivateListen` where the daemon runs the server |
| Run a provider's private server for a launch (in the daemon, or in the holder that outlives it) | `ServerHost` (`src/terminal/server_host.rs`), given by `terminal::backend::Helpers::server_host` to `PrivateServer::start`; the holder side is its companions ([README](../../apps/daemon/src/holder/README.md)); a provider links to the server a holder kept through `AgentProvider::rebuild_launch` |
| Start a terminal and its program for the daemon (it lives in a holder, or in this process where none is installed) | `terminal::backend::start` with `Helpers::issue` for the launch's helper credentials (`src/terminal/backend.rs`); the lifecycle around it is `terminal::pty::PtyCore`. `platform::term::spawn` is what the local backend and the holder itself call |
| Whether a session's agent is in a turn, before acting on it | `LiveSession::turn_reading` and `TurnReading` (`src/session/turn_reading.rs`), which combine the title's activity, the dialog sighting and the hooks' status (the rule: `docs/standards/daemon-processes-and-io.md`, "Writing text into a session") |
| Write the daemon's own paste or key into a terminal | `platform::term` (`Pty::write_input` with `Input`), which a held terminal answers over the link (`holder::client::HeldTerminal`) |
| Give a helper process the launch key | a file for the `octoboardd` helpers that take `--key-file` (`src/key_file.rs`: `write` makes it owner-only, `read` reads it), the same file for the git hook helpers, whose path the `OCTOBOARD_DAEMON_CREDENTIAL_PATH` variable carries (`src/session_git_hooks/`); Claude Code's own HTTP hook URL carries the key inside the owner-only settings file (`src/adapter/claude/`); where the key may not be is in `docs/standards/daemon-processes-and-io.md`, "Processes" |
| Read a request's body before any answer goes out, the body limit and its `413` | `src/request_body.rs` (`drain_unread`, outermost; `buffer`, inside the guard); the daemon's router and a holder's listener layer them |
| Classify control rights and check the Direct route allowlist | `src/authority.rs` holds principals, rights and the Direct route allowlist. `src/protocol/requests.rs` classifies every request, `src/server/control/mod.rs` checks admission and `src/coordinator/direct/` owns the pairing claim. |
| Check a request's Origin and Host, compare a key, make a key | `src/request_guard.rs` (`headers_allowed`, `key_matches`, `same_secret`, `generate_key`); the daemon's guard is `src/server/access.rs`, and a holder's helper routes use it too |
| Run an agent's CLI as an account for a short query | `src/adapter/account_cli.rs`: `query` (admits the run, held to `Bounds::agent_query`), `admitted_command_in` asks the provider for a background run home inside the admission. `admitted_command_in_home` uses the same command builder for a home the caller already holds, and always admits the account's own directory; `AdmittedCommand::run`, `run_leaving_descendants` for a CLI that hands its work to an application that must outlive it, and `run_query` only where the account's directory is already held (a sign-in); `failure_detail` words a failure |
| An account's directory | `adapter::account_dir` (the pinned directory, else the agent's default; `src/adapter/account_cli.rs`) |
| The variable a launch exports to run an agent's CLI on the session's pinned account | `adapter::pinned_config_dir_export` (`src/adapter/mod.rs`, beside `pinned_config_dir`): the name and value for `LaunchPlan::env`, nothing for the default account; refuses a pinned directory that has gone and one the agent's variable cannot name (`Unstartable::DirNotExportable`); not yet called by a provider. For a directory already in hand, `adapter::config_dir_export_of` gives the same name and value and the same refusal (`coordinator/skills.rs` uses it) |
| Add, update or remove a package (a connector included: `coordinator/extensions/connectors.rs`) or a marketplace of the extension library; read or write its files | `coordinator::extensions` and `extensions::Library` (`src/coordinator/extensions.rs`, `src/extensions/mod.rs`): the one place that stages, installs and removes a package's versions; never write under `paths::extensions_dir()` elsewhere |
| Fetch a marketplace or plugin from a git repository | `extensions::fetch` (`src/extensions/fetch.rs`), with the user's `git`; never an agent's plugin command |
| Which skills, plugins and MCP servers a session's launch is given from the library, and in what way | `coordinator::extensions::resolve_for_launch` (rules, versions recorded), `LaunchExtensions::gather` and `for_provider` (`src/extensions/launch.rs`); a provider declares how it takes them in `Capabilities::extensions` and builds them with `src/adapter/extension_dirs.rs` and `launch_servers.rs` |
| Whether a file is a plugin's manifest, or a marketplace's catalogue, and where | `providers::plugin_manifests`, `providers::marketplace_formats` and each descriptor's `extension_formats` (`src/providers/mod.rs`) |
| List the skills an agent offers a session | `AgentProvider::skills` over a `SkillScope` (`src/adapter/skills.rs`), reading shared parts (front matter, `Listing`, `Budget`, `children`) from there and a file's text through `read_text_of_owner` (`src/adapter/files.rs`); `coordinator::skills::list_session_skills` builds the scope and waits for the scan through `blocking_pass::within_deadline` under `AppState::skill_scans`; whether an agent has skills is `Capabilities::skill_mention` |
| Read JSON a user wrote for an agent (a settings file, an inline configuration value) | `adapter::user_json` (`src/adapter/user_json.rs`): the provider states what its agent's CLI takes in `Takes` and calls `parse` (or `strict_text`, for the text with what is taken off blanked) rather than writing its own comment stripper; Qwen Code's `settings_file.rs`, OpenCode's `opencode/mod.rs`, Antigravity CLI's `antigravity/home.rs` and GitHub Copilot CLI's `copilot/accounts.rs` read through it |
| A provider's fact (names, install page, binary, instruction file, tool-name prefix and separator, detection markers, declared capabilities) | its descriptor: `AgentId::descriptor` and `providers::descriptors` (`src/providers/mod.rs`) |
| Where an agent keeps its files; the variable and value that point its CLI at a configuration directory, and the directory a variable's value stands for; its records directory | the descriptor's `layout` (`AgentLayout`, `src/providers/layout.rs`; each provider's value is its `LAYOUT` in `src/providers/<id>.rs`), read through `config_dir_export`, `config_dir_of_export` and `records` rather than `config_dir_var` and `records_dir` alone |
| Name an MCP tool as a provider presents it | `qualified_tool_name` (`src/session_tools/catalogue/mod.rs`), from the descriptor's tool-name prefix and separator |
| Refuse to add, import or repoint an account for an agent that has the default account only | `coordinator::accounts::require_owned_accounts` (`src/coordinator/accounts.rs`), reading `Capabilities::owned_accounts` |
| A provider's settings, and the codes only it raises | the descriptor's `settings` and `codes` (`src/providers/mod.rs`); stored by `src/store/provider_settings.rs` |
| Which settings a workspace, a project or a session may hold its own value for | `SettingDescriptor::overridable` is the rule; `ProviderDescriptor::is_overridable`, `overridable_settings` and `known_compatibility` (`src/providers/mod.rs`) query it or filter held values; requests are checked by `check_compatibility` (`src/agents/launch_settings.rs`) |
| The provider settings a launch reads (the application-wide values with the switches some launch level holds on top) | `coordinator::launch::launch_provider_settings` for a session, `provider_settings_with_compatibility` for a chain not yet a session (`src/coordinator/launch.rs`) |
| Refuse an operation a provider does not offer (sign-in, MCP server sign-in, kick, reset credits, configuration sharing) | `CodedError::require_offered` (`src/protocol/errors.rs`), giving `provider_unsupported` |
| What a provider offers one made compatible with it (MCP servers, skills, prompts, commands, agents, instructions) | `CompatibilitySource` (`src/adapter/mod.rs`), reached through `LaunchSpec::compatibility_source` (the sources are set by `adapter::compatibility_sources_of`); Claude Code's is `src/adapter/claude/compatibility.rs`, Codex's `src/adapter/codex/compatibility.rs` |
| A consumer's use of a compatibility source (translating its MCP servers, keeping secrets off argv, linking skills and prompts) | `src/adapter/compatibility_offer.rs`; each consumer's own part is in its provider's directory ("Agent records, hooks, adapters and MCP", above) |
| Describe one program's agent for another to start; choose the effort it runs with | `AgentDefinition` (`src/adapter/agent_definition.rs`); `Chosen` and `nearest_effort` (`src/adapter/agent_choice.rs`, shared by Codex's and Grok's choosing) |
| Tell an agent that a session's own agent starts what of the session binds it | `session_tools::role::spawned_agent_description` |
| Tell the user what of a session's skills, agents and commands a launch left out | `GivenExtensions` (`src/extensions/outcome.rs`) of `SkippedItem`s (`src/protocol/skipped_items.rs`) |
| Read a plugin's manifest; a file it names, inside the plugin; its root written into a text | `plugin_manifest`, `file_inside` and `with_plugin_root` (`src/extensions/launch.rs`) |
| A value for every provider (a setting per provider, a model and effort per provider) | `protocol::PerAgent<T>` (`src/protocol/agents.rs`), indexed by `AgentId` and serialised in registry order |
| A provider's behavior (launch plan, work before the terminal starts, installed version, titles, terminal screens and dialogs, accounts, model catalogue, status line, what marks a background task's processes: `task_process_marker`) | `adapter::provider(agent)` giving the `AgentProvider` (`src/adapter/mod.rs`); its accounts through `AccountOps` (`src/accounts/ops.rs`), its models through `ModelCatalogue` (`src/agents/models.rs`) |
| Open a session's conversation in its agent's desktop application | `coordinator::native_app::open_session_in_app` (`src/coordinator/native_app.rs`) checks the session and the host, archives a session that is not archived first (`lifecycle::archive_keeping_branches`, which removes no branch or worktree, after `lifecycle::ensure_group_unlocked`) and keeps the trees the user chose (`processes::keep_chosen`, shared with `lifecycle::archive_requested`); what each agent's application is asked is `AgentProvider::native_app` giving a `NativeApp` (`src/adapter/mod.rs`), which an agent declares through `Capabilities::native_app_scheme` (`src/providers/mod.rs`), and a refusal is `adapter::native_app_unavailable`; whether the application is installed comes from `platform::open::native_app`, the URL is opened by `host_open::native_app::open_url` |
| Save, read, delete or announce an entry of a workspace's or a place's memory; check a draft against the entry rules | `coordinator::memory` (`src/coordinator/memory.rs`: `save_memory`, `read_memory`, `delete_memory`, the `*_and_announce` writes, `checked_draft`, `place_of`, `refuse_while_place_in_use`); a refusal is a `MemoryRefusal` that each caller words for itself |
| Whether a launch turns an agent's own memory across sessions off | `adapter::turns_native_memory_off` (`src/adapter/mod.rs`) sets `LaunchSpec::native_memory_off` for every session while memory is on, for a provider whose descriptor declares its `native_memory` `NativeMemory::Switchable` (`src/providers/mod.rs`), which `ProviderInfo` also serves; the provider applies its own switch |
| Call CoreFoundation on macOS | `src/platform/cf.rs` (`Object`, `string`, `url`), not a second set of declarations |
| Whether a session with a process is at rest, or what it is busy with (an open in the agent's application judges by `AppState::what_it_is_doing`, a handoff by `AppState::what_stops_a_handoff`, which counts a session idle with background tasks as at rest) | `src/state/status.rs` |
| Wait for a session whose process was ended to be recorded down | `coordinator::launch::wait_until_stopped` (`src/coordinator/launch.rs`), with its `stop_timeout` |
| Whether a session may be handed off now | `refuse_unless_it_can_be_handed_off` (`src/coordinator/handoff.rs`); the `handoff_session` request and the MCP tool of the same name (`src/mcp/tools/handoff.rs`) both go through it |
| Codex's app-server handshake; reading a JSON-RPC reply | `src/adapter/codex/app_server.rs`; `src/agents/json_rpc.rs` |
| Deliver a session's message through a provider's own server instead of its terminal | `MessageTransport` and `PrivateServer` (`src/session/term/mod.rs`); `send_message_with_id` tries the transport first and, while the session's conversation is not yet known, falls back to the terminal write, and returns the `Route` taken (`Queued`, `Steered` or `Terminal`); starting its queue gives a `QueueStart`; a message the agent's queue refuses is `RefusedByAgent` and one the server holds is `HeldByServer`; Codex's is `src/adapter/codex/transport/` |
| Whether a delivery error may still have reached the agent's own queue | `acceptance_uncertain` (`src/messaging/delivery.rs`; the coded error `message_acceptance_unconfirmed`) |
| Codex's thread state database (its location, repointing rows, carrying or forgetting threads) | `src/adapter/codex/threads.rs` (through `ThreadRegistry`, `src/accounts/thread_registry.rs`) |
| The executable a launch's helpers (hook, MCP server, status line) run | `self_update::helpers::helper_exe` (`src/self_update/helpers.rs`), used by `coordinator::launch`: the holder's copy of the build under a holder, else a copy of the running build rather than the daemon's own path, which an update replaces |
| Open a session on someone's behalf rather than from a request (a scheduled run) | the opening path of `open_session`: `resolve_open_with` and `open_session_with` (`src/coordinator/open.rs`), with `AccountGate` (`src/coordinator/accounts.rs`) choosing which account states refuse; settings saved to be opened later are checked by `check_saved_open` (the account's quota and sign-in are then judged when the session opens, and settings that name no account are checked with `AccountGate::Unchecked`, under which no account's state refuses them). A scheduled task's next run is `scheduled_tasks::next_run` in `scheduled_tasks::local_zone()` (`src/coordinator/scheduled_tasks/next_run.rs`) |
| Look up a known record or fail with its `unknown_*` error | `Store::require_project`, `require_workspace`, `require_account`, `require_session` |
| Whether an agent is on the added list (every agent is while the list is undecided) | `Store::agent_is_added` (`src/store/agents.rs`); refusing a request for an agent that is not: `refuse_unless_agent_added` (opening a session) and `refuse_unless_agent_added_to` (any other purpose), `src/accounts/choice/refusals.rs` |
| Clean a project's or an agent's tag list before storing it | `normalise_tags` (`src/coordinator/validate.rs`) |
| Word what became of a delivery | `Delivery::note` (`src/messaging/delivery.rs`) |
| Word a notice to an owner, or a session's role after its parent changed | `src/messaging/owner_notices.rs` (`tell_owner_*`, `parent_changed_notice`, `new_owner_notice`, `transferred_to_you`, `transferred_to_owner`, `first_report_on_bind`, `bound_by_user`, `bound_to_owner_by_user`, `role_after_owner_change`, `duties_under_new_parent`) |
| Name a session or put a title on one line in a model-facing message | `src/messaging/naming.rs` (`label`, `named_session`, `one_line`, `quote`) |
| Which agent and account a session started for another opens with; the accounts of an agent as a listing shows them; why one cannot open a session | `src/accounts/choice/` (`started.rs`: `choice_for_started_session`; `automatic.rs`: `candidate_accounts`; `standing.rs`: `cannot_open`) |
| Refuse an operation on a locked or an archived session | `state::refusals::ensure_unlocked`, `refuse_if_archived` (`src/state/refusals.rs`) |
| Walk which sessions are bound to which (an owner's sessions, its team, a group, owned counts) | `src/state/bindings.rs` (`bound_sessions`, `team`, `group_in`, `owned_counts`) |
| Serialize changes to which directories a workspace's projects use | `AppState::claim_project_association` (`src/state/claims.rs`) |
| Inspect a project's migration destination or update its directory | `inspect_destination` and `update_project_checked` (`src/coordinator/projects.rs`) back `detect_directory_agent` with `migration_project` and the directory change in `update_project`. The hub tool `migrate_project` (`src/mcp/tools/settings.rs`) shares the destination check and goes through session approval for the write, including answers from external MCP. `src/coordinator/projects/migration.rs` stages and verifies cross-volume copies. `Store::save_project` (`src/store/projects.rs`) commits the directory and memory changes together. |
| Keep a project at its current directory while using its path, or reserve it for migration | `AppState::hold_project_location` and `AppState::claim_migration` (`src/state/claims.rs`) |
| Word what a session taking over another's work is told | `TAKEOVER_OPENING` and `takeover_prompt` (`src/messaging/texts.rs`); the handoff package itself is `src/handoff/` |
| Archive a session whose work is finished (an owner archiving itself, a `done` report) | `coordinator::lifecycle::archive_finished` with its `Finished` rule (`src/coordinator/lifecycle/finished.rs`) |
| Strip escape sequences from a program's output | `text::escapes::strip_escapes` |
| Share the steps of the two transfer tools | `Parties` and friends in `src/mcp/tools/transfer/mod.rs` |
| Write a session's launch overrides (model, effort, compatibility switches) | `Store::set_session_launch` or `set_session_launch_unless_archived` (`src/store/sessions.rs`, through its one guarded writer), published to clients by `AppState::set_session_launch` (`src/state/sessions.rs`) |
| Change a session's model, effort and compatibility switches; resume checks | `coordinator::model_change::set_session_model`; `coordinator::resume::check_can_resume` and `locate_conversation` |
| Drop a live session | `coordinator::exit_watch::unregister_live`, which runs `AppState::remove_live` and `after_live_removed` around withdrawing the session's request |
| Keep a missing `git`'s `binary_not_found` through to a reply or a `GitStatus` | `project_git::no_git_or` for an action that words its other failures itself; `StepFailure::no_git` for a step recorded on a `GitStatus` (`src/project_git/mod.rs`) |
| Re-read projects when a session's git moves refs | `project_git::ref_moves::moved` |
| Check whether local target branches of session-owned branches moved | `branch_origin::target_moves::schedule` for the common Git directory, or `observe_project` when starting from a project |
| Cap a pass of blocking per-entity work | `blocking_pass::each_blocking` from async code; from a thread with no runtime, a pass waited for only until a deadline, with a stuck key skipped while it is stuck: `blocking_pass::within_deadline` (the async sibling for paths is `hostfs::place::looked_within`) |
| Read the system's process table | `src/platform/proc_table/` (`ledger/table.rs` and `terminal/shell/busy.rs` read through it) |
| Resolve a project path for a host action, or judge what a terminal link may reach | `browse::scope::resolve_project_path` / `resolve_project_directory`; `path_links::resolve::reach`, which holds the refusal rules |
| Check a directory exists and can be looked at | `hostfs::require_directory` (absence only from NotFound; any other failure is `directory_unreadable`) |
| Call the running daemon from another process (CLI modes, git hook modes, the MCP stdio bridge) | `src/loopback.rs` (`post`, `connect`, `exchange`; a non-2xx answer is an error whose status `error_status` and body `error_body` give) |
| Store free text trimmed, blank as unset | `text::trimmed_or_none` |
| Read the clock; format a timestamp | `src/time.rs` (`now_millis`, `now_micros`, `now_secs`, the RFC 3339, compact and readable stamps) |
| Send the settings, a workspace or a project to clients | `AppState::publish_settings` (or `broadcast_settings`), `publish_workspace`, `publish_project` (`src/state/field_versions.rs`), which stamp the field versions |
| Refuse a write based on a field another client changed since | `AppState::checked_write` with a `RecordKey` (`src/state/field_versions.rs`), taken by `update_settings_checked`, `update_workspace_checked`, `update_project_checked` and `update_account_requested` and held until the change is published; it raises `write_conflict` |
| Poll a condition, or wait for a session's output to go quiet | `src/session/wait.rs` (`wait_for`, `wait_quiet`) |
| Compare two readings of a text whatever their wrapping (a terminal row, the input box) | `src/session/text.rs`: `bare`, a text without its whitespace; the one entry point for any whitespace-insensitive comparison in `src/session/` |
| Resolve the user's shell environment and binaries | `src/env_shell/` (`resolve_binary`; `capture_failed` words the refusal of a request that needed the environment and could not take it) |
| How a provider's CLI is installed and updated; the installed and latest version of a CLI, and its update | `AgentProvider::cli_packaging` (`CliPackaging`, `src/adapter/mod.rs`: layouts, marker files, the CLI's own check, its maker's manifest, npm and Homebrew names), read only by `src/agents/cli/`; an account's own version `AgentProvider::account_version` |
| Read a page a session pushed, or a question set's answers, against the page's kinds | `PageContent::parse` and `PageContent::check_answers` (`src/protocol/page_content/mod.rs`); a refusal is a `PageContentError` naming the path and the kind's schema |
| Tell which kinds of component are input fields or make a form, or find an item of a kind in a page given as JSON | `INPUT_KINDS`, `FORM_KINDS` and `first_item_of_kind` (`src/protocol/page_content/mod.rs`) |
| Read a session's conversation as feed entries, or follow it live | `RecordStore::feed_reader` and `FeedReader` (`src/records/feed/mod.rs`) for what one provider's lines mean; `ConversationFeeds::join` (`src/state/conversation_feeds.rs`) for the entries a following connection reads; a connection reaches both only through `coordinator::conversation_feed::Connection` |
| Read or build the content of a user's message (text, mentions, images, files in order) | `MessageSegment` and its helpers in `src/protocol/composer.rs` (`normalised_segments`, `segments_text`, `segments_images`, `segments_files`, `segments_with_paths`); `send_message` and a queued message carry `segments` only, and `coordinator::messages::shaped_message` turns them into the text and the `Shape::Images` pieces for delivery; code does not read an images list or a files list beside them |
| Where an image goes in a message written into an agent's terminal (in its place among the text, or ahead of it) | The provider's `ScreenReader::keeps_pasted_images_in_place` (`src/session/screen.rs`, overridden in `src/adapter/<id>/screen.rs`), read by `term::terminal_pieces` (`src/session/term/mod.rs`); generic code never branches on the agent for it. A provider with its own server builds its items from the pieces itself (Codex: `src/adapter/codex/transport/`) |
| Where the files Octoboard keeps for a session's agent (pasted images, attached files) are saved, running or interrupted | `session::scratch::files_home` (`src/session/scratch.rs`): the scratch directory while the process runs, the composer directory (`AppState::composer_dir`) for an interrupted session |
| Move the files of a message put on the composer queue to where they outlive the process, or copy them into another session's composer directory for a transfer | `session::queued_files` (`src/session/queued_files.rs`): `plan` reserves names. `Planned::abandon` releases them or `Planned::commit` stages copies. Call `Moved::finish_off_runtime` on acceptance to remove the originals or `Moved::undo` on definite refusal to discard the copies. Dropping `Moved` keeps both when delivery is uncertain. For transfers use `copy_between` and `Copied::discard` on refusal |
| Ask the user a set of decision questions, or take the answers to one | `coordinator::questions` (`src/coordinator/questions.rs`): `ask` for the `ask_questions` tool, `withdraw_pending` for `withdraw_questions`, `submit_question_set` for the answers; no other code writes the `question_sets` table |
| Refuse an operation before the user is asked about it, changing and claiming nothing | The coordinator's check-only functions, beside each operation: `workspaces::check_deletion`, `projects::check_deletion`, `lifecycle::check_deletable`, `bindings::check_binding`, `check_release` and `refuse_if_claimed`, `account_switch::check_switch_target`, `handoff::check_handoff`, `model_change::restarted_by_change`, `open::account_to_open`; `AppState::refuse_if_claimed` for a session under a claim |
| Tell which branches and worktrees of an inspection a removal with given forced targets takes | `branch_cleanup::remove::goes` for an archive or deletion, `branch_cleanup::project::goes` for a project's removal |
| Refuse images in a message to an agent that takes none, or too many | `require_message_images` (`src/coordinator/messages.rs`), which the composer's messages and a question set's answers both go through |
| Read the local image files a tool call attaches | `ImageSource` (`src/mcp/tools/local_images.rs`), shared by `show_page` and `ask_questions` |
| A running session's scratch directory, or a folder under it, for files Octoboard keeps for its agent (pasted images, attached files) | `session::scratch` (`src/session/scratch.rs`): `scratch_of` (refused with `unknown_session` or `session_not_running`) and `subdirectory`, which makes only the folder and never the scratch directory above it, so a process that ended meanwhile is `session_not_running` and nothing is left orphaned; `not_running` is that refusal |
| Take something a client uploads in parts, held until its save | `session::upload::Uploads<B: Body>` with a `Kind` and an `UploadBudget` (`src/session/upload.rs`), one per family on a connection; a family supplies its `Body` (in memory, or a spool file) |
| Name a failure or notice on the wire | `Code` in `src/protocol/codes.rs`; failure to `error` reply through `src/protocol/errors.rs` |

The wire contract is held by five checks: `protocol::bindings` (the generated TypeScript must match the Rust types),
`protocol::schema` (the JSON Schema in `contracts/protocol/` must match them), `protocol::crosscheck` (the two must
agree on every property), `protocol::compatibility` (the schema only grows against the last release's snapshot unless
`GENERATION` is raised) and the UI's `daemonCodes.test.ts` (every code the daemon declares has a record and wording in
the UI).

### Test support

The helpers tests use rather than a hand-rolled version (the rules are in `docs/standards/tests.md`). They are in
`src/test_support/` unless stated.

| Need | Helper | Why not hand-rolled |
|---|---|---|
| A script of the test's own as a program | `test_support::fake_agent` | One dispatcher executable per test binary; a fresh executable per test costs tens of ms of macOS code-signature evaluation on first `exec`, read as a too-short timeout under parallel runs |
| Waiting on anything a spawned process does, or on any condition | `PATIENCE`, polling and returning early; `test_support::until`, the polling wait on a condition | Endpoint-security software can stall every `exec` for seconds |
| Whether a process still runs | `test_support::is_running`, `assert_stops_running` | On Windows a process is gone only once its handle is signalled |
| A loopback stand-in's connections | `is_port_probe`, `probe_port`, `accept_past_probes`, `accepted_past_probes`, `accept_from`, `assert_only_probes_connected` | The running daemon sends `HEAD /` to every port a session's tree listens on |
| Waiting for a status or hook effect applied later | `reports_applied`, `hook_applied`, `LiveSession::settle_program_status`, `HookQueues::settled` | Applied on a queue or task of its own |
| Asserting a stand-in session was sent nothing or something | `running`, `heard_after_marker`, `output_containing`, `exit_settled` | The marker orders only against writes already made |
| Models and efforts of a workspace, project or session | `offer_models` | The check runs against the CLI installed on the machine |
| Shortening a production window | `#[cfg(test)]` getters returning `PATIENCE` with `thread_local!` overrides (`settle`/`SETTLE_OVERRIDE`) | Asserting or widening the figure hides a real defect |
| Lowering a production budget | `TREE_DIFF_STDOUT_OVERRIDE`, or `Bounds` passed in where the work runs on threads of its own | A `thread_local!` override does not reach those threads |
| A paused-clock advance | `runtime_advanced`, `tasks_idle`, `runtime_settled`, `within` | Nothing on a paused clock blocks on real I/O |
| A real-time exception | `next_millisecond` (`test_support/clock.rs`) | Real time is spent only inside a named helper |
| The test-only provider's switches | `providers::test_provider`, `test_support::test_provider` | Never edit a real provider |
| A free port | `test_support::ClosedPort` (`closed_port::let_go`, `platform::proc_table::listening_ports`) | Binding port 0 and dropping the listener leaves a child's copy until its `exec` |
| Taking a file lock whose holder has just let go | `test_support::lock_once_free` | A process another test is starting shares the open lock file until its `exec` |
| Skipping for a missing cgroup or old git | `cgroups::skip`, `grouped_launch`, `ChildCgroup::new`, `init_reftable`, `skip_without_reftable` | They fail under `OCTOBOARD_REQUIRE_CGROUP=1` / `OCTOBOARD_TEST_REQUIRE_REFTABLE` in CI; never a bare `eprintln!("skipped")` |
| Holders | `holder::client::test_holders` | Code a test reaches takes the data directory from its caller |
| A repository tracking a remote, with its upstream moved on (a bare `origin`, a project clone, a pusher clone; extra remotes, tracking branches, worktrees) | `test_support::tracked_repo::TrackedRepo`, `rev` | The remote, the clones and the worktrees are set up in one place with the same layout in every test |
| Git read-only check fixtures | `test_support/git.rs` (`move_modification_time_back`, `git_dir_state`), `git_has_show_ref_exists` | Stale stat information plus a positive control |
| Windows host paths and stand-ins | `host_path`, `file_url`, `commit_holding`, `tree_holding`, `stand_in_launch_echoing`, `stand_in_running_steps`, `idle_stand_in`, `console_writer` | Windows `git` cannot hold some fixture names; Git Bash scripts are not native stand-ins |
