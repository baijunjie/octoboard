# Account quota readings

How Octoboard reads the account quotas described in `docs/product/account-quotas.md`, for the accounts its "Which
accounts have a quota" section names: how a quota is read (OpenCode Go's included), the sign-in email a reading carries, how the sign-in of an agent whose quota is unavailable is read, when readings are taken,
what a reading leaves behind (Claude Code's first-run set-up included), where Grok Build's readings run, how a run of an
agent's CLI is stopped and what the daemon's log records of readings.

## How a quota is read

Octoboard asks the agent's own CLI, given the environment a session of that account would get: the login shell's
environment, with the agent's configuration directory set to the account's directory (left as the shell has it for the
default account) — except Grok Build, GitHub Copilot CLI and Antigravity CLI, whose readings run against private directories. Grok Build reaches the account’s sign-in from that directory (see "Where Grok Build's readings run" below). It runs from the home directory, with no terminal. The
CLI looks after its own sign-in, Keychain access and token refresh; Octoboard never uses a credential and never contacts
a service of its own, with the one exception of OpenCode Go (see "OpenCode Go's usage" below). It reads the agent's
local sign-in record only to take the account's email from it (see "The account's sign-in email" below). Each agent is
asked over the channel it offers its own front ends:

| Agent | What is run | What it is asked |
|---|---|---|
| Claude Code | `claude -p` in stream-JSON input and output mode, keeping no session, with no MCP servers (`--strict-mcp-config` and an empty `--mcp-config`) | Its `get_usage` control request, after `initialize` |
| Codex | `codex app-server`, with its plugins, remote plugins, apps and hooks turned off by `-c features.…=false` overrides | `account/rateLimits/read`, after `initialize` |
| Grok Build | `grok agent --no-leader stdio`, in a process of its own rather than through a Grok already running | `_x.ai/billing`, after `initialize` |
| Antigravity CLI | The CLI in an Octoboard-owned directory, using the system credential store | Its JSON `/usage` result supplies each model group's remaining fraction and reset time. This spends no model turn. |
| GitHub Copilot CLI | The CLI's SDK server in an isolated configuration directory | It confirms the account identity before reading the plan, its monthly budget with its reset time, and the Session and Weekly limits where the CLI reports them. |
| OpenCode | Nothing: its CLI has no usage command | OpenCode Go's documented usage endpoint, asked by the daemon itself (see "OpenCode Go's usage" below). |
| Qwen Code | — | For key accounts, the CLI reports local usage statistics. |
| Pi | — | Model providers bill their own keys or subscriptions. |

A credit pool uses its provider's declared native window name when available. GitHub Copilot CLI calls its
monthly credit pool **Plan**. Other credit pools are shown as **Weekly**, **Monthly** or **Credits** according
to the length of the period the agent reports.

The agents mark these requests as experimental, so a reading that fails or cannot be understood only makes that
account's quota unavailable and affects nothing else. A reading is given 60 seconds and at most 8 MiB on its standard
output, beyond which it fails; its error output fails nothing, and only its first 4 KiB are kept for the reason a
failure gives.

An account whose directory does not exist is not run at all: it is reported as not logged in (see "Quota states"
in `docs/product/account-quotas.md`), and reading its quota never creates the directory, so one the user deleted
stays deleted. The default account names no directory of its own; for the default Codex account the same state comes from Codex's own refusal of a home
that does not exist. An account whose directory exists is reported as not logged in only when the agent itself says
it holds no credential of any kind there:

- **Claude Code**: no sign-in token, no API key and no subscription, while on Anthropic's own API;
- **Codex**: the quota request is refused for want of a sign-in, and Codex reports no account while it requires an
  OpenAI sign-in — which includes a home whose only key is `OPENAI_API_KEY` or `CODEX_API_KEY` in the environment;
- **Grok Build**: the quota request is refused for want of authentication and no sign-in method is set as the
  default, or it is refused because the stored credentials are invalid or have expired.

GitHub Copilot CLI and Antigravity CLI check for a sign-in item in the daemon host's credential store:
Keychain on macOS, Credential Manager on Windows and Secret Service on Linux. The lookup reports only
whether the item exists. On Linux an item in a locked collection counts as present. A store that cannot be reached,
such as a Windows logon without a vault or a Linux session without Secret Service, gives an unknown result.

Copilot also recognizes a cleared login list and a token saved in its configuration with the user's consent.
For a login still named in the configuration without a saved token, a missing credential-store item means
signed out.

After a failed quota probe, Antigravity CLI uses the item's presence as a separate sign-in reading. A missing item
means signed out when the account environment has no `GEMINI_API_KEY`. With a key and a missing item, sign-in
is unknown. A signed-in or unknown result keeps the quota failure and any previous quota windows.

An account that runs on credentials with no plan quota behind them — an API key, Claude Code on Bedrock, Vertex or
Foundry, Codex on a custom or open-source model provider, Grok Build on an xAI API key — is signed in, and reads as
having no quota to report (see "Why a quota is unavailable" in `docs/product/account-quotas.md`), not as not logged
in. A Codex or Grok Build refusal for want of a sign-in that comes without the state telling the two apart is a failed reading. Neither not logged in
nor no quota to report is a failed reading.

Readings live in the daemon's memory only, the sign-in email included. They are never stored, are not part of the
application settings a console session can read, and are never exported with the configuration (see "What is not
configuration and never travels" in `docs/product/configuration-export-and-import.md`), so after the daemon restarts
every account starts unread again.

### OpenCode Go's usage

OpenCode's CLI has no usage command, so for OpenCode the daemon asks OpenCode Go's documented usage endpoint itself:
the one reading that uses a credential and contacts a service, an exception made for this endpoint alone. The
credential is OpenCode's own Go key — the `opencode-go` entry, of type `api`, in the `auth.json` OpenCode keeps in its
data directory — a plain API key that needs no refresh. It is sent as a bearer token in
`GET https://opencode.ai/inference/go/v1/usage` and nowhere else: over HTTPS only, following no redirect, through the
proxy the login shell's environment sets for that address, and given at most 20 seconds, less when the reading has less
of its 60 seconds left. The key is held only for that request: it is never stored, written to the daemon's log, put
into an error or sent to a window or a session.

The answer is read as follows:

- **A usage answer**: one window per meter it holds — its rolling, weekly and monthly meters as **OpenCode Go 5h**,
  **OpenCode Go weekly** and **OpenCode Go monthly** (see "Quota windows" in `docs/product/account-quotas.md`) — with
  the meter's percentage as the share used and its reset time as the window's. A meter the endpoint reports as rate
  limited counts as fully used. A meter with any other status, a percentage outside 0 to 100, or an answer with no
  meter, is a reply that could not be read. The reading names no plan.
- **The key refused** (HTTP 401): a failed reading, never not logged in.
- **A refusal saying the key has no Go subscription** (HTTP 403, `EntitlementError`): no quota to report.
- **Any other answer, or none**: a failed reading.

An account with no Go key sends nothing. When OpenCode holds some other credential for it — another model provider's
entry in `auth.json`, or, asked of `opencode auth list` when that file holds none, a key OpenCode takes from the
environment — it has no quota to report. When no credential can be found, the reading is empty — no plan, no windows,
no reason — and says nothing about the sign-in: the account is neither refused nor passed over for it. An OpenCode account is never read as not logged in, since OpenCode works with
no credential at all (on its free models, a key written in its configuration, a local provider).

The endpoint, the key's place, the answer's shape and the refusal of a made-up key were measured with a real Go
account on OpenCode 1.19.0; the refusal of a key without a Go subscription, a rate-limited meter and the real length of
the monthly period follow the vendor's documentation.

## The account's sign-in email

Each reading also carries, as `email`, the email the account is signed in with, so that accounts can be told apart. It
is taken from the agent's own sign-in record on this machine, read as a file, whenever the account is read:

| Agent | Where the email is taken from |
|---|---|
| Claude Code | `oauthAccount.emailAddress` in `.claude.json`: the one in the account's directory, and for the default account the file Claude Code itself uses — `.claude.json` in the directory the login shell's `CLAUDE_CONFIG_DIR` names, else `~/.claude.json` |
| Codex | The `email` claim of the ID token (`tokens.id_token`) in the directory's `auth.json`, or, when that claim is missing or not text, the email of its OpenAI profile claim. The token's signature is not checked. |
| Grok Build | The `email` of the entries in the directory's `auth.json`, when every entry that has one gives the same address; none when they differ |

For Codex and Grok Build the directory is the account's own, and for the default account the one the login shell's
environment gives the agent (`CODEX_HOME` or `GROK_HOME`, else the agent's own default directory). The address is
taken trimmed, and only when it is a single line of at most 254 characters.

The email is read whatever the quota reading's outcome, so an account whose quota could not be read still has one. It
is none:

- when the account reads as not logged in (see "Quota states" in `docs/product/account-quotas.md`), whatever a
  leftover record says, and when its directory does not exist;
- for the default account, when the login shell's environment could not be read, since its record's place follows
  that environment; an account the user owns is still read from its own directory then;
- when the record is missing, cannot be read or understood, or holds no email — including a Codex account that keeps
  its sign-in in the system keyring rather than in `auth.json`. This is never a failure: the reading goes on as it
  would without it.

A failed reading that keeps the windows of an earlier one (see "Quota states" in `docs/product/account-quotas.md`)
takes the email of the newer attempt, so the email is always the latest attempt's. Nothing else in the record is kept, and the email is never
written to the daemon's log (where any address the agent prints is masked too; see "What the daemon's log records of
readings" below) or put into an error. Settings shows it in the accounts table and in both account dialogs
(see "The accounts table", "The account details dialog" and "The account settings dialog" in
`docs/product/agent-accounts.md`); nothing else shows it — not the account pickers, the rail's account quota panel,
the menu bar icon or a session's information — and a session is not given it (see
`docs/product/listing-agents-from-a-session.md`).

## Reading the sign-in of an agent whose quota is not read

For an agent whose plan quota Octoboard does not read (see "Agents whose quota Octoboard does not read" in
`docs/product/account-quotas.md`), each reading of an account is of its sign-in alone, taken on the same occasions and
for the same accounts as a quota reading (see "When quotas are read" below) and reaching every window the same way. The
agent's provider answers it from the agent's own sign-in record on this machine or from a short query of its CLI run as
the account, never with a credential. An account whose directory does not exist reads as not logged in without anything being asked, as
for a quota reading, and a login shell environment that could not be read is a failed reading. Otherwise the reading
is one of:

- **Signed in**: no plan and no windows, with the email the agent's sign-in record gives, when it gives one;
- **Signed out**: no plan, no windows and no email, in the not-logged-in state (`quota_not_signed_in`), with all that
  follows from it (see "An account that is not logged in" in `docs/product/account-quotas.md`);
- **Cannot tell** — no record to read, one the provider does not understand, or a query that failed: no plan, no
  windows, no email and no reason. It says nothing about the sign-in: the account is neither refused nor passed over
  for it, it is not a failed reading and is not tried less often, and the window shows no login state for it.

Pi reads saved model-provider credentials, including keys and OAuth. Qwen Code checks configured provider keys or
saved subscription sign-in.

A client cannot tell a signed-in reading that carries no email from one that cannot tell, so the window shows the
**Logged in** badge for such an agent's account only when the reading carries its email (see "The accounts table" in
`docs/product/agent-accounts.md`).

## When quotas are read

- **Not for an account that is turned off** (see "Turning an account off" in `docs/product/agent-accounts.md`),
  unless a session is running on it (a session with a process: starting, working, waiting for the user or awaiting
  instructions): no trigger below reads it otherwise, no kick is ever started on it, and a session asking for fresh
  readings never reads it, a running session or not. Turning it off with no session running on it discards its held
  reading, so no stale reading or failure is shown for it and its backoff does not survive; with one running, it goes
  on being read as before, and the poller's next look discards its reading once the last such session has stopped, and
  does not read it again. Turning it back on reads it at once with no failure held against it.
- **In the background**, every account is read about every **5 minutes** while the daemon runs. An account whose
  reading fails is tried again after 10, then 20, then 40 minutes, and every 40 minutes after that, until a reading
  succeeds and the interval goes back to 5 minutes. An account that is not logged in, or that the agent says has no
  quota to report, is not a failure, and stays on the 5-minute interval.
- **Once a window resets**, the account is read again whatever the interval: when a window held for it, out-of-date
  ones included, has a reset time that passed after its last attempt began, it is read about **30 seconds** after
  that reset time, giving the service a moment to roll the window over. A reset is acted on once: a reading taken for
  it that fails leaves the account on its interval and retries as above.
- **A new account**, or an agent found available after the daemon started, is read within about 15 seconds.
- **When an account's login ends** (see `docs/product/logging-accounts-in.md`), its quota is
  read again whatever the interval: at once after a successful login, and within about 15 seconds after any other
  end.
- **Opening the Agent accounts section** of Settings asks for a fresh reading. Such a request reads the accounts whose
  last attempt is older than the interval above, and also, once their last attempt is more than **30 seconds** old,
  the accounts that show no windows because the agent says they are not signed in or have no quota to report, so a
  sign-in done outside Octoboard (in a session of the agent, say) shows up the next time this section, or a menu or
  panel below, is opened. Every
  other account keeps its reading until it is due: one whose directory does not exist, one with windows (out-of-date
  ones included) and one whose reading failed. An account whose reading is already running is not read again, so
  opening the section repeatedly starts little or nothing extra. The readings already held are shown at once either
  way.
- **Opening the menu bar icon's menu**, in the macOS application, asks for the same, each time the menu begins to
  open (see "The icon's menu" in `docs/product/menu-bar-icon.md`).
- **Opening the rail's account quota panel** asks for the same, each time the panel opens, whether the mouse floats it
  in or a tap or the keyboard opens it; a tap on a panel the mouse floated in is not a new opening (see
  `docs/product/account-quota-panel.md`).
- **When a session asks**, with `list_agents`' `refresh`, the accounts it covers are read again once their
  last attempt is at least **60 seconds** old (see `docs/product/listing-agents-from-a-session.md`).
- **After a kick** (see `docs/product/starting-usage-windows.md`), the account is read again once the kick has ended,
  whether or not it succeeded.
- **After a usage limit reset is redeemed**, the account is read again once Codex has been run for it, whatever the
  outcome (see "How a reset is redeemed" in `docs/product/usage-limit-resets.md`).
- At most **four** readings, kicks and redeems of a usage limit reset, together, run at once across the whole daemon,
  and one account is never read twice at the same time. While a kick runs on an account the account is not read either,
  unless its login ends meanwhile.

Each finished reading reaches every connected window straight away. A fresh successful reading can also continue a
turn waiting after the usage limit stopped it while automatic switching is on (see "When no account qualifies" in
`docs/product/automatic-account-switch.md`).

## What reading a quota leaves behind

Each reading starts one process of the agent — for OpenCode none but the `opencode auth list` it may run to find the
account's other credentials (see "OpenCode Go's usage" above); none is started once shutdown has begun, and no
conversation is started (a kick does make a request; see "What a kick leaves behind" in
`docs/product/starting-usage-windows.md`). Once the agent has replied, its standard input is closed and it is given up to **6 seconds** to exit by itself, since it may still be
finishing work begun for the request — Claude Code can be writing a refreshed sign-in back to the Keychain then, which
ending it at once could lose. The wait never runs past the reading's 60 seconds, its output still counts towards the
8 MiB, and it ends at once when the daemon begins shutting down. A process still running when the wait ends is stopped
(see "How a run of an agent's CLI is stopped" below), and the reply it gave is read all the same. A process that gives
no reply in time, writes too much, or is running when the daemon shuts down is stopped too. However it ends, the helper
processes it started are ended with it. Where the CLI allows it without changing which sign-in is used, the reading
leaves out the user's MCP servers, plugins and hooks: Claude Code's MCP servers are not started, and Codex's plugins,
apps and hooks are turned off for the reading. Claude Code still loads the user's settings, since they can decide which
credentials are used, and Grok Build offers no way to leave anything out.

Some writes into the account's directory cannot be avoided:

- **Claude Code** synchronises the user's installed plugins and registers the running process under `sessions/`; the
  registration is cleared by a later start of Claude Code.
- **Codex** writes its model cache, its log databases and a temporary directory it clears on its next start.
- **Grok Build** writes into a directory of Octoboard's own instead, its model cache, session search index and log
  included; a sign-in it refreshes during the reading is saved to the account's `auth.json` (see "Where Grok Build's
  readings run" below).

### Claude Code's first-run set-up

In a config directory Claude Code has not run in before, or one with migrations pending after an update of Claude
Code, Claude Code's quota reading, the `claude mcp list` of an MCP inventory (see "How a Claude Code account is read" in
`docs/product/account-mcp-servers-and-connectors.md`) with the `claude auth status` before it, and `claude agents
--json` each carry out Claude Code's own first-run set-up and pending migrations there, as its next launch by the user
would have done: measured on Claude Code 2.1.330, `.claude.json` gains its first-run keys (`firstStartTime`,
`firstStartVersion`, `machineID`, `migrationVersion` and others, `userID` too for all but `claude auth status`), a
backup of it is written under the config directory's `backups/`, and a `theme` kept in `.claude.json` is moved into
`settings.json`. Octoboard leaves
these changes as they are. In a config directory Claude Code has run in, none of these runs changes a configuration
file. Codex's quota reading, model listing and MCP inventory change no configuration file of Codex's in either case;
Grok Build's readings run in a directory of Octoboard's own (see "Where Grok Build's readings run" below).

## Where Grok Build's readings run

Grok Build's quota reading, its model listing (`grok models`, see "The models offered" in
`docs/product/model-and-reasoning-effort.md`) and its kick (see "How a kick runs" in
`docs/product/starting-usage-windows.md`) never run against the account's own directory: run against a Grok home it
has not run in before, each of these commands appends `[marketplace] default_skills_installs_purged = true` to that
home's `config.toml`, the kick's before any request is sent. Each runs instead against a directory of Octoboard's own,
`~/.octoboard/agent-query-homes/grok/<digest>/quota/`, `…/models/` or `…/kick/`, where `<digest>` is a digest of the
account's directory as it really is on disk, so two spellings of one directory share it. The directory is kept between
runs. An account's directories are removed when the account is removed (before its directory is moved to the Trash,
where that option is ticked) and when the account is pointed at another directory, which removes those kept for the
directory it leaves; they are found by the account's directory as it is written too, so they go even when that
directory itself is gone. What they hold, and who can read it, is in `docs/product/files-octoboard-owns.md`.

Before every run the directory is given a fresh copy of the account's `config.toml` — or none, where the account has
none — so an edit of the account's configuration is picked up at the next run. The sign-in is not copied: the run is
given the account's own `auth.json` through `GROK_AUTH_PATH`, so it reads as the account and a sign-in Grok refreshes
is saved where the account keeps it; where the login shell's environment already sets `GROK_AUTH_PATH`, that value is
left as it is. Grok takes that file's lock beside it, `auth.json.lock`, so a refresh by one of these runs and one by
the user's own `grok` wait on each other. The account's `config.toml` is left as it was. What Grok writes while it
initialises and runs — its documentation, logs, caches, its model cache, the session record of a kick and the marker
above — lands in Octoboard's directory. Because the copy of `config.toml` is fresh every run, Grok appends its marker
and repeats its first-run step there each time; measured on Grok Build 1.0.92, that changes nothing outside the
directory. Grok's log grows with every run, so the directory's `logs/` is removed before each. The quota reading's and
the model listing's directories keep everything else Grok laid down in them between runs. The kick's does not: once
a kick has ended, everything it left in `…/kick/` is removed — the copy of `config.toml`, the session record, logs and
caches alike — all but the directory's lock file, so nothing piles up from kick to kick and Grok lays the directory
down afresh at the next kick.

Each directory is held by one run at a time: a run of the same kind for the same account that finds it held waits for
it within the run's own time limit — the reading's and the kick's 60 seconds, the model listing's fifteen — and the
time spent waiting comes out of that limit. A quota reading or a kick gives the wait up at once when the daemon shuts
down. When the directory cannot be prepared or is still held when the wait ends, the run is not made: the quota
reading is a failed reading, the model listing gives the command's failure as the reason there is none (see
"While the list is being fetched, and when there is none" in `docs/product/model-and-reasoning-effort.md`), and the
kick is a failed kick (see "When an account is kicked" in `docs/product/starting-usage-windows.md`). None falls back to
the account's own directory.

Claude Code's and Codex's quota readings and kicks, and Codex's model listing, run against the account's directory.

## How a run of an agent's CLI is stopped

A reading's agent, and every other short run of an agent's CLI that Octoboard makes with no terminal — starting a usage
window (see `docs/product/starting-usage-windows.md`), redeeming a usage limit reset (see
`docs/product/usage-limit-resets.md`), reading an account's MCP servers and connectors (see
`docs/product/account-mcp-servers-and-connectors.md`), listing an agent's models (see "The models offered" in
`docs/product/model-and-reasoning-effort.md`), checking with `claude auth status` whether a Claude Code login succeeded,
and `codex unarchive` — is stopped the same way when Octoboard ends it: on its timeout, when it writes too much, when it
fails, when it does not exit after its reply, or when the daemon shuts down.

- **It is asked to exit first**: `SIGTERM` goes to its process group, so that the CLI can finish what it is writing.
  Claude Code, for one, saves its `.claude.json` by writing a temporary file and renaming it into place, and one killed
  in between leaves the temporary file behind.
- **It is killed if it is still running 6 seconds later**, and its helper processes with it.
- **During a shutdown the wait is shorter**: once the daemon has begun shutting down, a run it stops for that reason —
  a reading, a usage window being started, a reset being redeemed or an account's MCP servers and connectors being
  read — is killed at most **3 seconds** after being asked
  to exit, and one of these that was already being stopped when the shutdown began is killed at most 3 seconds after
  it began. The other runs are not stopped by a shutdown, and keep the full 6 seconds whenever they are stopped.

## What the daemon's log records of readings

The daemon's log (`~/.octoboard/logs/daemon.log`, see `docs/product/files-octoboard-owns.md`) is told when an account's
readings change, not of every reading: an account whose readings keep succeeding writes nothing. Kicks and redeems of a
usage limit reset are not covered here.

- **An account that goes from signed in to not logged in** is logged as a warning: a reading finds it not logged in
  (see "Quota states" in `docs/product/account-quotas.md`) while the last reading that could tell — one with windows
  or with no quota to report — found it signed in. Failed readings in between do not count either way. The entry gives the reason: for Claude Code
  the fields of the account its `initialize` reply reported that decided it (`tokenSource`, `apiProvider`,
  `apiKeySource`, `subscriptionType`), followed by the error of its usage request when that was refused; for Codex that
  the quota request was refused for want of a sign-in and no account is reported; for Grok Build the refusal of its
  quota request; for an account whose directory does not exist, the reading's own reason. It also gives the failure the
  readings before it ended in, when they were failing.
- **An account that is signed in again** after reading as not logged in is logged as information.
- **A reading that starts failing**, or fails for a different reason than the failed reading before it, is logged as a
  warning, with how long the agent ran and the reason. Further failures for the same reason are not logged. The
  reasons are compared as written to the log.
- **Readings that recover**: an account whose readings were failing and that reads as signed in again is logged as
  information, with the reason it last failed for. Failed readings followed by not logged in are neither a recovery
  nor, unless the account was last seen signed in, a sign-out.
- **A process Octoboard ends itself** is logged as a warning every time, with how long the agent ran and why: it gave
  no reply within 60 seconds, its output went past 8 MiB, the daemon is shutting down, its output could not be read,
  or it was still running when its time to exit after the reply ran out (see "What reading a quota leaves behind"
  above), in which case the entry says how long after the reply it was ended and why. A process that exits by itself,
  before or after replying, is not logged here. It is logged even when the daemon's shutdown was the reason, although
  such a reading is not otherwise recorded.

Each entry names the agent, the account's id (none for the default account) and the agent process's pid (none when
nothing was run). Warnings also carry the end of the agent's error output — the last 8 lines of the last 2 KiB of the
part that is kept (see "How a quota is read" above), joined into one line — and the sign-out and failure warnings carry
up to 3 lines the agent printed besides its reply that it marks as an error or a sign-in status (a `type` of `error`
or `auth_status`, or an `error` field). A line from the agent is cut to 300 characters.

A sign-in reading (see "Reading the sign-in of an agent whose quota is not read" above) is logged by the same rules,
signed in counting as a reading that found the account signed in; one that cannot tell is not logged and changes
nothing of what has been seen of the account, and neither does OpenCode's empty reading of an account with no
credential found (see "OpenCode Go's usage" above).

What has been seen of each account is kept in the daemon's memory only, and forgotten when the account is removed or
pointed at another directory. After the daemon starts, an account's first reading is never a change of sign-in, though
a first reading that fails is logged as starting to fail.

Everything the agent wrote passes through redaction before it reaches the log: email addresses, keys and tokens in
the shapes services issue them (`sk-…`, JSON Web Tokens and the like), any run of 32 or more key characters mixing
letters and digits, the word after `Bearer` or `Basic`, and the value after the name of a secret — a word that is or
ends in `token`, `secret`, `password`, `passwd`, `apikey`, `api_key`, `authorization` or `credential` — as in
`"refresh_token": "…"`, `password: …` or `token=…`, are masked. It errs towards masking too much. The agents are not
run with any debug output turned on for this: the log holds only what they print anyway.
