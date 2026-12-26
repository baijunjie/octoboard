# Isolating agent CLI probes

Rules for keeping a probe of an agent CLI, or of a live Octoboard session that launches one, off the user's own
configuration, accounts and Octoboard data, and for building the scratch homes and config directories such a probe runs
in so that they behave like the agent's own.

## A probe is not read-only: give it its own scratch directory

Running these CLIs writes into the user's real configuration. The product's rule against touching the user's global
agent configuration does not extend to probes, and a probe cannot avoid it, so plan for the residue instead.

The configuration written is whichever one the probed CLI resolves, not necessarily the default location:
`CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `GROK_HOME` are user settings that stripping the agent markers rightly keeps, so
a probe launched from a shell that exports one writes into that directory. Look for the residue there, and when the
probing is done tell the user what it left in their configuration.

A throwaway config directory built as a symlink farm over the user's real one — the arrangement that keeps the login
without copying a credential — **writes through every entry left symlinked**. So before the run, give the farm a real
file or directory of its own for each entry the CLI writes: its config file, its trust store, and an empty directory in
place of the symlinked session store, or the probe's own session records land in the user's home. What stays symlinked
still collects the run's residue, a live-session index, logs and caches among it, so include it in what you tell the
user the probe left.

A link into the user's home also carries the CLI's own migrations across it, which can move or replace the user's
files rather than write beside them: Antigravity CLI's migration out of its earlier layout, run through a launch
directory whose data directory linked to the home's, moved the user's rules, skills, hooks and MCP configuration out of
the home into the scratch directory, and even in a plain run it replaces a newer `config/hooks.json` or
`config/mcp_config.json` with the earlier one (`docs/agent-cli-reference.md`, "Antigravity CLI", "Injection: a
directory of the launch's own"). A migration shows only in a home that holds the layout it migrates from. So before
running a CLI against the user's home or a directory linked into it — a probe, or a launch arrangement a provider
builds — measure in a scratch home seeded with the CLI's earlier layout what each command writes, moves and replaces,
and count every command the daemon runs on its own (a version probe, a model listing, a quota reading) among them:
`agy models` migrates, `agy --version` does not.

A setting the probe needs goes in the configuration of the project it runs in, never in the agent's own config file:
for Codex `<cwd>/.codex/config.toml`, which Codex layers over `CODEX_HOME/config.toml` once the project is trusted;
for Claude Code the project's `.claude/settings.local.json`. The agent's home directory, `~/.codex` say, may be the
user's real one under any `HOME` — a symlink a dotfile manager or a scratch home links to it, or the real `CODEX_HOME`
a Codex probe keeps for its login — so an edit there changes the user's own setup.

Bring a login into a scratch directory by reference, never by copying the credential file: a token the CLI refreshes
through a copy is written only to the copy, leaving the user's own file with a token the refresh may have retired. For
Grok Build, `GROK_AUTH_PATH` set to the absolute path of the user's `~/.grok/auth.json` logs in a scratch `GROK_HOME`
with nothing linked into it.

**A throwaway `HOME` does not contain everything either**: some residue lands machine-wide whatever `HOME` and `TMPDIR`
say, and one piece has to be prevented before the run rather than cleaned up after it. On macOS, Claude Code's first
TUI run registers the throwaway `HOME`'s own `Applications/Claude Code URL Handler.app` with LaunchServices as the
system-wide `claude-cli://` handler, and it stays registered after the scratch directory is deleted; so write
`"disableDeepLinkRegistration": "disable"` into the scratch config directory's `settings.json` before the first
launch, and remove a handler already registered with `lsregister -u <app path>`. A Codex TUI start in a scratch home
launches a managed `codex app-server` daemon from that home (parent pid 1) that keeps running after the TUI exits and
fills the home's `packages/` with a few hundred megabytes; find it with `ps` by the home's path and kill it when the
probe ends. The rest, with versions, is in the "Residue the probes leave outside the scratch directory" paragraph of
`docs/agent-cli-reference.md`'s "Sharing a configuration directory between accounts" section.

Use a dedicated scratch directory as cwd, never a shared one such as `/tmp`: each CLI records a per-directory trust
decision in the user's own config (Claude Code in the `.claude.json` of the config directory in effect, under
`projects[<path>].hasTrustDialogAccepted`), so probing directly in `/tmp` marks `/tmp` itself trusted and every later
probe run with `/tmp` as its own cwd silently starts out trusted, quietly invalidating any test of untrusted-workspace
behaviour. Below a trusted directory it depends on git (read out of the Claude Code 2.1.294 executable): a directory
that is not in a git repository is trusted through any trusted directory above it, without a trust screen and with its
own entry left at `false`, while inside a repository only directories up to the repository root count. So a fresh
scratch subdirectory of a trusted `/tmp` starts out trusted too unless it is a repository. Codex asks only inside a git
repository and records the trust for the repository's root, from a linked worktree the main checkout's (the
"Folder-trust confirmations" section of `docs/agent-cli-reference.md`), so a Codex probe run from this repository or any
worktree of it marks the user's own clone trusted in their `config.toml`; give a Codex trust probe a fresh `git init`
inside its scratch directory instead. Probes also leave session records behind in the user's agent directories.

A fresh scratch directory is by definition untrusted, and Claude Code stops there on its folder-trust dialog and
does nothing else — a probe that looks like it produced no output at all is usually sitting on that dialog. Grepping
the captured output for the dialog's words finds nothing either: as of Claude Code 2.1.289 its full-screen UI places
each word with a cursor-move sequence instead of printing spaces, so strip escape sequences *and* all whitespace before
matching any text in a capture. Unless untrusted behaviour is the thing being measured, answer the dialog once in that
directory before any measurement, with the keys the "Folder-trust confirmations" section of
`docs/agent-cli-reference.md` gives: an Enter on its own — a pasted line's trailing CR included — ends the session.

When several probes run concurrently, each needs its own distinct scratch directory, and expect to see the other
probes' trust entries and session records — that residue is not evidence of a defect.

## A throwaway `HOME` silently loses a login kept in the OS credential store

Applies to any probe or daemon run that needs a signed-in CLI. Several CLIs keep their login in the system credential
store, which is found through the real home (on macOS `~/Library/Keychains`), not in their config directory, so under
a throwaway `HOME` they come up signed out with nothing saying why. Before isolating a CLI by `HOME`, look up where its
login lives in its section of `docs/agent-cli-reference.md`.

- **Running the CLI directly:** keep the real `HOME` and point the CLI's own config-directory variable or flag at the
  scratch directory: `COPILOT_HOME` for GitHub Copilot CLI, which under a `HOME` with no keychain asks on its terminal
  whether to store the token in plain text, a question nothing answers in a scripted run; `--gemini_dir=<dir>` for
  Antigravity CLI, whose login is one keychain entry shared with Google's Antigravity app and IDE, so a probe's sign-in
  or sign-out there is the user's own.
- **Claude Code is the opposite case:** setting `CLAUDE_CONFIG_DIR` costs it the login whatever directory it names.
  Leave the variable unset, never set it to repair a login that looks broken, and under a throwaway `HOME` symlink
  `<throwaway HOME>/Library/Keychains` to the real `~/Library/Keychains`, which brings back every account's login
  without copying a credential and leaves the config directory inside the throwaway `HOME`, where the probe owns it
  (measured in the "Moving a conversation to another config directory" section of `docs/agent-cli-reference.md`).
  This is how a daemon run, whose `HOME` has to be a throwaway one, keeps Claude Code signed in.
- Codex keeps its login in its config directory and stays signed in with `CODEX_HOME` pointed at the user's real
  `~/.codex`, so the arrangement that works for one CLI is not carried over to another without looking it up.

## Ask the user before a probe runs a login flow that can open their browser

Applies to any probe of an agent's sign-in — `claude auth login`, `codex login`, `grok login` — including one against a
scratch config directory, **and to any Grok Build run at all whose home holds no login**, since Grok starts the same
sign-in inline on a plain run. The scratch directory isolates only the credential written on disk; the authorisation
runs in the user's own default browser, which is usually already signed in to the provider, so the flow can complete
against their real account with nobody approving it (a Grok Build login did, in about five seconds), leave a
server-side session that deleting the scratch credential does not revoke, and put pages up on their screen.

So ask first, naming the agents and saying that pages will open, and leave the probe undone if the answer is no. Without
that, read the authorisation URL only through routes that open nothing: Claude Code with `BROWSER` set to a script that
records its argument; Codex through `codex app-server`'s `account/login/start` or `codex login --device-auth`. Grok
Build and plain `codex login` open the browser themselves and nothing found stops them (`docs/agent-cli-reference.md`,
"Signing in a config directory without a terminal"), so they have no such route. A login that has to complete is done
by the user, against an account they choose. If one completes anyway, tell the user which account it signed in, so they
can revoke the session on the provider's side.

**For Grok Build, a throwaway `GROK_HOME` and `HOME` with no `auth.json` do not keep a run off the user's account**
(Grok Build 1.0.62, macOS). A first run there, with no login intended, ran the inline sign-in through the already
signed-in browser and wrote a real token into the scratch home within seconds, with nothing in the probe's own output;
a later run with `auth.json` emptied to `{}` still authenticated with a session token from somewhere outside both
directories (source not found). A probe that must not touch the account sets `GROK_CODE_XAI_API_KEY` to a fake key,
which makes Grok select API-key auth instead of any cached token, and points the model it selects with `--model` at a
per-model `[model.<name>]` entry in the scratch `config.toml` carrying a `base_url` on `127.0.0.1` and a fake
`api_key`, so inference never leaves the machine. Confirm afterwards from `$GROK_HOME/logs/unified.jsonl`, not from
the terminal: its `auth method selection` record should name the API key with `has_cached_token` false, and no
`auth: inline auth flow` or `cached_token` record should appear.

## Confine to this machine every run of a real CLI that is not meant to use an account

Applies to any run of a real agent CLI, by hand or from a test, that a stand-in model service can answer. A scratch
home alone does not keep such a run off the user's account (the Grok Build sign-in above), so let the system hold it,
and check before the start, not only in the logs afterwards:

- On macOS, start the CLI under `sandbox-exec -f <profile>` with a profile that lets it, and everything it starts,
  reach only this machine:

  ```
  (version 1)
  (allow default)
  (deny network*)
  (allow network-outbound (remote ip "localhost:*"))
  (allow network-bind network-inbound (local ip "localhost:*"))
  ```

  Do not shorten the last two lines to `(allow network* (local ip "localhost:*"))`: that lets outside connections
  through. Unix sockets are refused too, so allow by path one the run needs.
- Before each start, with the same profile, see a request to an outside IP address fail and one to the stand-in
  succeed. Use an address, not a name: a name can fail to resolve under a profile that still lets connections out.
- Right before the start, check that the home and config variables the CLI will get name the scratch directories, that
  no login is in them, and that the configuration there points the model at the stand-in with a fake key.

The profile confines the CLI's own connections only, not files, the system credential store or a page it has the
browser open. A sandbox cannot be started inside it, so what an agent's own sandbox does cannot be measured there.

## A probe never spends or changes anything on a real account

Applies to probing any agent request that acts on the account rather than reading it — using a Codex rate limit reset
credit, for instance — through the CLI, its app server or a session. Reading an account's state (its quota, its
credits) against the real login is fine; an action is not, since it cannot be undone and the user's account is the
only one that holds what it spends. Measure such an action only where there is nothing to spend: from a scratch config
directory with no login, which gives its not-signed-in reply, or against a fake or stub. What can be learned only
from a real account — what the action does to it — stays unmeasured and is recorded as unmeasured, unless the user
runs it, or explicitly agrees to it, on an account they choose.

## A probe that goes through the daemon runs against the user's live Octoboard data unless its `HOME` is a throwaway one

The daemon derives its data directory — its database, its single-instance lock and its port file — from `$HOME`, and has
no other setting that moves it. So a probe that does not need a logged-in agent — the protocol, the terminal socket, the
window's connection — runs the daemon, or a copy of the app, with a throwaway `HOME`: the user's board is untouched and
it runs alongside their own Octoboard. For a session that draws real output there without a model turn, open a Codex
session: with no login under that `HOME` it stops at its sign-in screen, and with a dummy API key in that `HOME`'s
Codex `auth.json` (`{"auth_mode":"apikey","OPENAI_API_KEY":"sk-..."}`) it gets past it to idle. Open it right after a
fresh start: once the daemon's first quota reading finds the account not signed in, `open_session` is refused with
`account_not_signed_in`. To open another, stop and start the daemon again rather than `restart` it, since `restart`
prints no key.

**Drive it from a client of its own on the control WebSocket, and build no application for it.** The daemon on its own,
plus a small client on the control WebSocket (the "`GET /ws/control` — management and status" section of
`apps/daemon/PROTOCOL.md`), connecting with the key from the daemon's stdout startup line since the port file holds no
key, to create the workspaces, projects and sessions, read the events and send the answers, is the whole instrument
whenever what differs between agents is on the agent's side: the window's rendering of a dialog, and answering it, are
agent-independent, so once they have been exercised for one agent, confirming the behaviour for the next needs no
window, no packaged build and none of the screen-recording or accessibility permissions that driving a window needs.
Build the application only for behaviour the Tauri shell itself carries.

Launch it from an emptied environment, `env -i HOME=<dir> TMPDIR=<dir> … /usr/bin/open -n <app>`, never with
`open --env` overrides alone: `open` hands the app the calling shell's whole environment besides the variables it
names, so a `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `GROK_HOME` exported there — an agent session exports
`CLAUDE_CONFIG_DIR` routinely — points the run's agents at the user's own configuration despite the throwaway `HOME`,
and for Codex and Grok Build at the login kept there too. The same goes for a daemon started straight from the shell.

**On Windows the throwaway home keeps only the daemon's own data apart.** There the data directory comes from
`USERPROFILE`, so a second daemon started with its own `USERPROFILE` and a `--port` of its own leaves the user's board
alone. `octoboardd start`, `stop` and `restart` act on the daemon of the data directory their own `USERPROFILE` names,
so run them with the scratch `USERPROFILE` set too (`docs/product/daemon-command-line.md`, "Running in the background
from the command line"). But every agent it runs, its quota readings included, gets the real user's
`USERPROFILE`, `APPDATA` and `LOCALAPPDATA` back, since the daemon lays the logon's variables (`HKCU\Volatile
Environment`) over the environment it inherited, so those agents read and write the user's own `.claude.json`, `.codex`
and `.grok`. Treat such a run as one on the real configuration and report its residue.

A fake agent CLI for such a daemon goes on `PATH` from the throwaway `HOME`'s shell rc file (`.zshrc` when `$SHELL`
is zsh), never by prepending it to the `PATH` the daemon is started with. The daemon launches every agent with the
environment of `$SHELL -l -i -c env`, and on macOS that login shell's `/etc/zprofile` runs `path_helper`, which moves
the system paths (`/etc/paths`, `/etc/paths.d`, where Homebrew's `bin` usually sits) ahead of everything inherited. An
inherited prepend therefore loses to an installed agent of the same name, and the *real* CLI launches under the
throwaway `HOME` with nothing on screen saying so; the rc file is sourced after `/etc/zprofile`, so an
`export PATH=<fake bin>:$PATH` there wins. For the same reason, making an agent unavailable in such a run takes
removing from `PATH` in that rc file every directory that holds it (`which -a <cli>`), Homebrew's `bin` included,
since the same CLI is often installed in more than one. Confirm from the session's process (`ps`) which executable
actually ran before reading anything off the screen.

Everything else a launched agent has to see belongs in that same rc file, for the same reason: the real `PATH` —
without it the throwaway `HOME`'s login shell finds no agent executable at all — and a config-directory variable such
as `CODEX_HOME` or `GROK_HOME` pointing at the run's own throwaway configuration.

A probe that needs a logged-in agent whose login cannot be brought into the throwaway `HOME` has to run on the real one.
Expect it to create workspaces and sessions in the user's real board. A probed build at a newer schema version migrates
the user's live database to that version on start, and the user's own build then refuses to open it as a version it does
not read; a probed build writes rows the user's own build may not expect even at the same version. So copy that database
aside first whenever the change being probed touches the schema, put it back during cleanup, and plan the cleanup as
part of the probe rather than after the fact.

Clean up in the order the daemon enforces, and leave time between the steps: archiving a session returns as soon as its
record is written, while the agent process is still only being asked to exit, so deleting the workspace straight
afterwards is refused for "running sessions" even though every session was archived. Wait for those processes to be
gone, then delete — the refusal is the daemon working, not a defect.

## Give a scratch daemon a Grok home in the state Grok itself leaves one

Applies to a probe that runs the daemon over a hand-built Grok home — a scratch `GROK_HOME` or account directory
(measured on Grok Build 1.0.62).

**Initialise the home before taking any baseline of it.** The daemon reads every account's quota by running the
agent's own CLI against the account's directory, the first time within about 15 seconds of its start and with no
session involved (`docs/product/account-quota-readings.md`, "How a quota is read" and "When quotas are read"). For Grok that is
`grok agent --no-leader stdio`, and its first run in a home never run before initialises it: `README.md`, `docs/`,
`installed-plugins/`, and `[marketplace] default_skills_installs_purged = true` appended to `config.toml`, following a
symlink into the file it points at. A probe asserting that a shared `config.toml` comes through a session untouched
then sees a change no session made. Run Grok in the home once beforehand, or pre-seed that marker line.

**Seed Grok's trust store in Grok's own format, or not at all** (the format is in the "Folder-trust confirmations"
section of `docs/agent-cli-reference.md`). A store Grok cannot read leaves every folder untrusted, so a session whose
directory holds an `AGENTS.md` — every hub session's does — gets the trust prompt, the daemon presses `y`, and Grok
fails to save the trust and quits about 0.3 s after start, which reads exactly like a daemon defect. Left out, the
store is created by that press. When a session in such a run ends right after it starts, read its final screen in the
daemon's saved output, `<HOME>/.octoboard/output/<session id>`, before suspecting the daemon.
