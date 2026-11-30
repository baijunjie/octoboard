# Starting a usage window that has not begun counting

Octoboard starts no window of GitHub Copilot CLI's; its plan budget has a fixed monthly reset. Antigravity CLI's and
OpenCode's windows are all model-specific windows (see "Quota windows" in `docs/product/account-quotas.md`), which are
never started. Pi has no provider plan quota, and Qwen Code's API-key
accounts expose local statistics only, so they have no windows to start.

A first-use window begins counting on the account’s next request after a reset, and until then the agent reports
it with no reset time: it shows no countdown (see "How an account's quota is shown" in
`docs/product/account-quotas.md`), and the longer it waits, the later its next reset comes. With **Start usage windows
automatically** on (see "Start usage windows automatically" below), Octoboard makes that first request itself — a
**kick** — and then reads the account again, so the window starts counting and its countdown shows. A kick uses a little
of the account's quota. The setting is off by default. It runs kicks for Claude Code, Codex and Grok Build.

A first-use window can have a placeholder reset time. Codex reports a reset that stays a whole window length ahead
of the moment it answers, moving with every reading. Octoboard follows each window's reported reset
time across readings of the account: when two readings at least **2 minutes** apart show that its time to reset has not
come nearer (by more than one minute) and that none of it is used, the window is not counting and is held as having no
reset time, like a window its agent reports with none: it shows no countdown, can be kicked, and ranks as a window that
has not started (see "Which account a session uses" in `docs/product/opening-sessions.md`); a window with any of it used
is counting. A reset that moves further ahead than the time passed (the window reset, or a reset credit was used) starts
the comparison afresh. A first reading has nothing to compare with, so a window shows the reset its agent reports until
a later reading, normally the background one about every 5 minutes (see "When quotas are read" in
`docs/product/account-quota-readings.md`), shows it is not moving. So a window that has just reset may be kicked up to
about one background interval after its reset, and right after the daemon starts a window that is not counting may show
a countdown until the next reading. After a kick, the window shows its countdown once a reading at least 2 minutes after
the last comparison finds its reset no longer moving, so usually at the next background reading rather than at the
reading right after the kick. A window its agent reports with no reset time is unaffected.

## Start usage windows automatically

The switch is a row of Settings' Agent accounts section (where it sits is in `docs/product/agent-accounts.md`). A
switch, **off to begin with**: whether Octoboard starts a usage window that has reset but not begun counting by sending
one small request on its account. While the switch is off the row's description says that once it is on, a usage window
starts counting once it resets, and while it is on that a usage window starts counting once it resets; either way it
adds that for this one small request is sent on each account, which counts a little toward the account's usage limits.
A "?" help tip at the end of the row's name ("About starting usage windows automatically") holds
the why and how: a usage window that has reset does not start counting until the account's next request, so until then
it shows no countdown and the longer it waits the later its next reset comes; with the switch on, one small request is
sent on that account with the agent's cheapest model to start it. The daemon stores it as `auto_start_quota_windows` and
keeps it, so every window shows the same; how it saves is in "How switches save" in `docs/product/settings.md`. A
console session can neither read nor change it, since it spends the user's quota (see "Who reads and changes what" in
`docs/product/agent-settings-tools.md`); a configuration export that includes the accounts carries it (see "The agent
account settings an export carries" in `docs/product/settings-in-a-configuration.md`). When a request is sent, what it
is and what it leaves behind are in the sections below.

## When an account is kicked

An account is kicked after any reading of it (see "When quotas are read" in `docs/product/account-quota-readings.md`), except
one a session asked for (see below), when all of these hold:

- the setting is on;
- the account is not turned off (see "Turning an account off" in `docs/product/agent-accounts.md`), the default account
  included;
- the reading succeeded: an account that is not logged in, whose directory does not exist, whose latest reading failed
  (even one still showing out-of-date windows) or that has no quota to report is never kicked;
- the reading shows a window with no reset time that is not a **model-specific** window (see "Quota windows" in
  `docs/product/account-quotas.md`), which is never kicked: the request goes to one model and cannot start another
  model's limit;
- that window has not been kicked in its current episode.

A reading a session asked for with `list_agents`' `refresh` (see `docs/product/listing-agents-from-a-session.md`) never kicks:
when it shows an account these conditions would kick, the account is marked due instead, so the background poller reads it again at its next look, within about 15 seconds, and kicks it
after that reading as it would after any other. What a session's request sets off is a reading and nothing more;
spending quota to start a window stays the user's setting, acted on at the readings Octoboard takes itself.

One kick covers every such window of the account at once. A window's **episode** ends only when a reading shows that
window with a reset time again, so a window still without one after its kick, and one whose kick failed, is not kicked
again until it has been seen counting. A failed kick is written to the daemon's log and is not retried; nothing about it
is shown in the window. Episodes live in the daemon's memory with the readings: they start afresh when the daemon
restarts, and an account removed or pointed at another directory loses its own.

Turning the setting on, in Settings or by an import that applies it (see "The agent account settings are applied with
the accounts" in `docs/product/settings-in-a-configuration.md`), looks over the readings already held at once
and kicks every account they call for, without waiting for the next reading; so does turning an account back on while
the setting is on. Turning the setting off starts no further kick; one already running goes on to its end and to the
reading after it.

## How a kick runs

A kick runs the agent's CLI the way a reading does (see "How a quota is read" in
`docs/product/account-quota-readings.md`), Claude Code's and Codex's against the account's own directory and Grok
Build's against a directory of Octoboard's own (see "Where Grok Build's readings run" in
`docs/product/account-quota-readings.md`), from the home directory, as one request with no terminal: a one-word prompt,
a one-line system prompt in place of the agent's own, as few tools as the CLI lets be left out (none at all for Claude
Code and Grok Build), one turn, and, where the CLI can cap it, a reply of at most 128 output tokens. It runs the agent's
non-interactive mode with its cheapest model at its lowest reasoning effort:

| Agent | What is run | Model | Reasoning effort |
|---|---|---|---|
| Claude Code | `claude -p hi …` | `haiku`, its alias for the newest Haiku | `low` |
| Codex | `codex exec … hi` | `gpt-6-luna` | `low` |
| Grok Build | `grok -p hi …` | `grok-4.7` | `low` |

The reply of a kick that succeeds is not read: a kick has done its work when the CLI ends with success, and one that
writes more than 64 KiB to its standard output is stopped and fails; its error output is limited by nothing, and only
its first 4 KiB are kept.

When the CLI ends without success, the log line gives the agent, its exit status and the last line of its standard
output followed by the last line of its error output, or just the one of the two that printed anything. Each of those
lines passes through the same redaction as the agent's other text in the log, and the text they make together is cut to
the same length (see "What the daemon's log records of readings" in `docs/product/account-quota-readings.md`).

The CLI is stopped after **60 seconds**, and when the daemon shuts down, by asking it to exit before it is killed (see
"How a run of an agent's CLI is stopped" in `docs/product/account-quota-readings.md`); whichever way it ends, the helper
processes it started are ended with it. None is started once shutdown has begun. A kick runs in the background, so the
reading that called for it is shown at once and the reading after the kick follows when it ends. That reading is skipped
when the daemon is shutting down, or when the account was removed or pointed at another directory meanwhile; when the
account's login ended meanwhile, the login's own reading stands in for it (see "When quotas are read" in
`docs/product/account-quota-readings.md`). Should the reading after a kick show another window that calls for a kick,
the account is kicked again.

## What a kick leaves behind

Claude Code, Codex and Grok Build keep no kick in their own conversation history. A kick leaves out as much of the user's setup as the CLI
allows without changing which sign-in is used:

- **Claude Code** keeps no conversation. The user's MCP servers are not started, no hook runs (the user's or a
  plugin's), and skills, slash commands, the user's `CLAUDE.md` and output style are left out. The rest of the user's
  settings still load, since they can decide which credentials are used, and the installed plugins are synchronised as
  for a reading. Measured on Claude Code 2.1.330 with a real kick, it changes no setting: in its own config
  directory it refreshes the caches it keeps in `.claude.json`, and writes a backup of that file, its model catalog cache
  and its plugin sync state, as any run of it does.
- **Codex** writes no session files. It runs without the user's `config.toml`, so its MCP servers, its `notify` program,
  its plugins, apps and hooks do not start; measured on Codex 0.167.1 with a real kick, `config.toml` is left as it was,
  and Codex writes only its model cache and its log and state databases. For the same reason an account whose
  `config.toml` chooses another credential store or another model provider cannot be kicked: its kick fails, and is
  logged as above.
- **Grok Build** writes the session record of a kick in the directory of Octoboard's own its kick runs against, not in
  the account's directory, so the kick is not in the account's Grok history; once the kick has ended, everything it left
  in that directory is removed, the record included, so nothing piles up from kick to kick (see "Where Grok Build's
  readings run" in `docs/product/account-quota-readings.md`). It loads the copy of the account's configuration there,
  which it offers no way to leave out. It does not take in Claude Code's skills, MCP servers, agents, rules or hooks,
  and it runs in a process of its own rather than through a Grok session already running. Besides the kick's own
  request, it sends two small requests of its own to title the session, which no option stops.
