# Compatibility between agents

What a session's launch is given while one of its agent's compatibility switches is on, so that the session loads
another agent's configuration as well as its own: Claude compatibility for Codex, Grok Build and OpenCode, Codex
compatibility for Claude Code and Grok Build. The switches themselves, their defaults and who may read them are in
"Claude compatibility" and "Codex compatibility" in `docs/product/per-agent-settings.md`; whether a switch is on for a
given launch — the session's own value, else its project's or its console's, else the agent-level one — is in "Which
value a launch uses" in `docs/product/compatibility-switches-in-launch-settings.md`, and "on" below means on as resolved
there. The rest of each agent's launch is in `docs/product/per-agent-launch-specifics.md`.

What a switch gives is worked out afresh on every launch, a resume and an account switch included, from the files as
they are then; a running process keeps what it was started with. Nothing is written into any of the agents' own files,
the user's or the project's, for it. An MCP server Octoboard cannot pass safely is left out whole while the others are
still passed, and nothing in the window says which were left out; skills, agents and commands left out are listed in the
session's notice `items_skipped` (see `docs/product/standing-session-notices.md`), except where a section below says
that one is not reported. The instructions a launch is given are followed by the agent as instructions: Octoboard does
not check what the agent reads or how it follows them.

## What a given agent is told

An agent one program is given from another's configuration, or from a plugin of the extension library where Octoboard
adds to it (see "Codex's agents" and "Grok Build's agents" in `docs/product/skills-and-plugins.md`), is started by the
session's own agent for a task. It does not get the session's role description. Beside its own instructions it is told:

- **the limits of its definition that the program does not enforce**: the tools it may or may not use, that it is only
  to read and plan, the hooks it sets and the skills it is to read first. Such an agent is given all the same, and
  nothing but its instructions then holds it to them;
- **what binds every agent a session starts**: to do its one task and hand the result back to the agent that started it,
  questions for the user included; to leave Octoboard's tools to that agent; not to merge, push, open a pull request or
  remove a branch or worktree unless its task says so; and not to use the program's own memory. In a console session it
  may read the console's projects and is not to change them.

## Claude compatibility for Codex

While Codex's Claude compatibility is on (see "Claude compatibility" in `docs/product/per-agent-settings.md`), every
launch gives Codex five things: a section of instructions and Claude Code's skills, agents, commands and MCP servers;
while it is off, it gives none.

**A "Claude Code compatibility" section** is appended to the developer instructions Octoboard already passes (after the
role description). It names the user-level Claude Code configuration directory — the directory of Claude Code's default
account as the launch's shell environment resolves it: a `CLAUDE_CONFIG_DIR` the user's shell exports, else
`~/.claude` — and the project-level one, the `.claude/` directory at the repository root and in any subdirectory the
task touches. It tells Codex, before planning or changing any file, to read at both levels what the task needs: the
settings files and the plugins they enable, the `CLAUDE.md` files with their `@` imports (and `CLAUDE.local.md` and
`.claude/CLAUDE.md`), skills, commands, agents and rules, and the documentation the entry files point to; that Claude
Code's MCP servers have already been added, so it is not to set them up itself; to apply `permissions.deny`,
`permissions.ask` and blocking hooks in full by intent, never lifted by agreement in the conversation, to carry out
other hooks by intent at the moment they would run, and not to use permission allowlists to get around those
restrictions; not to modify `.claude/` or create Codex configuration unless asked; that system, developer and user
instructions and the applicable `AGENTS.md` outrank the section, except that a Claude-side restriction holds against a
conflicting user instruction; and to say in one sentence which kinds of Claude rules it adopted and carry on. Codex
follows this as instructions: Octoboard does not check what it reads or how it follows it.

Where the launch gives Codex the skills themselves (see "Claude Code's skills" below), the section says instead that
they are among Codex's own skills, not to look for them, and to read a `SKILL.md` only for a Claude skill Codex does not
have that the user, a rule or another skill names: one left out, or one in the `.claude/skills` of a subdirectory below
the working directory. The section sends Codex to look for skills in full where no such skill was found, where Codex's
server refused them, and in a launch without the server (see "Codex's skills" in `docs/product/skills-and-plugins.md`).
Likewise, where agents were found the section says they are among the agents Codex can start, under the same names, and
to look for a definition only for one Codex does not have; and where commands were given it says that the user can call
them by name, and to look for a command's file only for one that is called for and whose text Codex was not given. A
conversation resumed keeps the section it was begun with.

Where a launch's command line has no room for the section, as can happen on a Windows daemon host, a hook gives it to
the conversation as context instead, at a resume too, or a shorter text stands in for it, which only names the
`CLAUDE.md` files and the restrictions to read and follow (see "When Codex's instructions do not fit the command line"
in `docs/product/per-agent-launch-specifics.md`).

### Claude Code's skills

The skills become Codex's own in the session, in its `$` picker and loaded when named, as the extension library's do and
by the same way in (see "Codex's skills" in `docs/product/skills-and-plugins.md`). They are found afresh at every
launch, in the order in which one wins over another:

1. the `skills` of the user-level configuration directory above;
2. the `.claude/skills` of the working directory and of each directory above it up to the repository root, nearest
   first; outside a repository, up to the home directory, not including it;
3. those of the plugins enabled in Claude Code, a plugin's manifest naming further places included, in the order Claude
   Code loads the plugins: as the user's settings name them, then those the project's settings add.

As in Claude Code, a user's or a project's skill hides one further down the list with the same directory name, without
a word, and one that `skillOverrides` in the settings turns `off` is not given. Of two that Codex would call by one name
the first is given and the other is reported, plugins' among them: Codex has no `<plugin>:<name>`. One of these skills
wins over one of the extension library's, and Codex's own skills win over both.

What of a skill Codex cannot carry out is judged from its `SKILL.md` alone, and only what would break it keeps it out:

| In the `SKILL.md` | What becomes of the skill |
|---|---|
| A command Claude Code runs as it loads the skill: `` !`command` `` at the start of a line or after a space, or a ```` ```! ```` block | Left out and reported: Codex would read the command where its output should be. Claude Code runs such a command inside a code block too, so one shown there as an example counts |
| `hooks` | Left out and reported: Codex would run it without them |
| `disable-model-invocation: true`, or `user-invocable-only` in `skillOverrides` | Given; Codex loads it only when the user names it |
| `user-invocable: false` | Given, and in Codex's picker too, which has no way to hide it |
| `allowed-tools`, `disallowed-tools`, `model`, `effort`, `context`, `agent`, `paths` and every other field | Given; Codex ignores the field, so the skill runs in the conversation itself, on its model and with its permissions |
| `$ARGUMENTS`, `${CLAUDE_SKILL_DIR}` and Claude Code's other variables | Given; the section above tells Codex what they stand for |

A skill of a project's `.claude`, the working directory's or one above it, whose `SKILL.md` a link leads out of the
repository to is left out and reported, unread: the project does not decide what is read elsewhere on the machine.
Outside a repository the directory holding that `.claude` is the boundary. Where the whole `skills` directory leads
out, it is reported once, by its name. The user's own links are followed. A skill whose `SKILL.md` is too large, is no
text or cannot be read is reported too. A skill that is the very file Codex already has, linked into both agents'
directories, is not given twice and not reported; a copy of it is reported as a name Codex already has.

### Claude Code's agents

The agents become roles of Codex's own in the session, which it starts for a task, as the agents of the extension
library's plugins do and by the same way in (see "Codex's agents" in `docs/product/skills-and-plugins.md`, which also
says what a started agent has and when one is left out). They are found afresh at every launch, in the order in which
one wins over another, which differs from the skills':

1. the `.claude/agents` of the working directory and of each directory above it up to the repository root, nearest
   first; outside a repository, up to the home directory, not including it;
2. the `agents` of the user-level configuration directory above;
3. those of the plugins enabled in Claude Code, a plugin's manifest naming other places included.

Each directory is searched at any depth. A user's or a project's agent goes by the `name` in its file, and a file
without a description, or without a name Claude Code takes, is no agent, as in Claude Code; a plugin's is
`<plugin>:<agent>`. Of two of one name the first is given and the other is reported. One of these agents wins over one
of the extension library's, and Codex's own roles win over both. An agent of a project's `.claude` that a link leads out
of the project to, with the boundary the skills have, is left out and reported, unread, and a directory that leads out
is reported once instead of its files. An agent whose file is too large, is no text or cannot be read is reported too,
by the file's name, a plugin's with the plugin's name before it.

| In the agent's file | What becomes of it |
|---|---|
| `model`: `haiku`, `sonnet`, `opus` or `fable`, or a full Claude model id naming one of them | The agent runs on the family chosen for that tier (see "Models for Claude agents" in `docs/product/per-agent-settings.md`) |
| `model`: any other | The agent runs on the model of the agent that starts it, and the user is told |
| No `model`, or `inherit` | The agent runs on the model of the agent that starts it |
| `effort` | Applied where the model takes it |
| `tools`, `disallowedTools`, `permissionMode: plan`, `hooks`, `skills` | Said in the agent's instructions; Codex enforces none of it. A plugin's `permissionMode` and `hooks` count for nothing, as in Claude Code |
| Every other field | Not carried over |

### Claude Code's commands

The commands become skills of Codex's own that only the user can invoke, as the commands of the extension library's
plugins do and by the same way in (see "Codex's commands" in `docs/product/skills-and-plugins.md`, which also says how a
command is named, how it gets its arguments and when one is left out). They are found afresh at every launch in the
`commands` of the places the skills come from, in the same order, at any depth: `commands/web/check.md` runs as
`$web:check`, a plugin's as `$<plugin>:<command>`. A directory below `commands` that holds a `SKILL.md` is one command,
of the directory's name. Of two of one name the first is given and the other is reported, and as in Claude Code a skill
wins over a command of its name, whether each is the user's or the project's. In a plugin that holds both, Claude Code
runs the command, as both have the plugin's name before theirs; Codex is given both, the skill as `$<skill>` and the
command as `$<plugin>:<command>`. One of these commands wins over one of the extension library's.

| In the command's file | What becomes of the command |
|---|---|
| A shell command Claude Code runs as it loads the text, or `hooks` | Left out and reported, as a skill is |
| `off` in `skillOverrides`, or `user-invocable: false` | Not given, and not reported: the user cannot run it in Claude Code either |
| `$ARGUMENTS`, `$0`, `$ARGUMENTS[0]`, the names in `arguments`, and `@` before a path | Given; the model fills them in and reads the files, as the skill tells it |
| `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PROJECT_DIR}` | Given, with the plugin's directory and the session's working directory in their place |
| `${CLAUDE_SESSION_ID}` | Given, and left as it is written |
| `name`, `allowed-tools`, `model` and every other field | Given; the field is ignored |

A command of a project's `.claude` that a link leads out of the project to, with the boundary the skills have, is left
out and reported, unread; a directory that leads out is not entered and is reported once, by the name its commands
would begin with. A command whose file is too large, is no text or cannot be read is reported too. Finding the skills,
agents and commands of one launch has one limit of time and of files; what is past it is not given.

### Claude Code's MCP servers

The servers for the session's working directory are passed as `-c mcp_servers.<name>.…` overrides. They are gathered as
Claude Code gathers them, by server name, a later scope replacing an earlier one:

| Scope | Where it is read | Taken when |
|---|---|---|
| User | `mcpServers` at the top of Claude Code's global config file: `.claude.json` inside a `CLAUDE_CONFIG_DIR` the user's shell exports, else `~/.claude.json` | Always |
| Project | `mcpServers` of each `.mcp.json` from the filesystem root down to the working directory, the nearest one winning | Only once approved: `enableAllProjectMcpServers` is true, or the server is listed in `enabledMcpjsonServers`, and it is not listed in `disabledMcpjsonServers`, in any of the user-level `settings.json` (in the user-level directory above), the working directory's `.claude/settings.local.json` and the working directory's entry under `projects` in the global config file. The project's shared `.claude/settings.json` approves nothing, so a repository cannot approve its own servers; managed settings are not read, so a server approved only there stays off |
| Local | `mcpServers` of the working directory's entry under `projects` in the global config file | Always |

A server that the working directory's entry lists in `disabledMcpServers` is dropped from every scope. Plugins'
servers are not passed. A server is also left out when:

- its name is `octoboard` (Octoboard's own), or is not made only of letters, digits, `-` and `_`;
- a server of the same name is defined in the `config.toml` of the Codex home the launch uses, or in a project
  `.codex/config.toml` — the working directory's and each one above it up to the repository root (the nearest directory
  holding `.git`; the working directory's alone outside a repository). Codex's own definition then stands. When one of
  these files exists but cannot be read or parsed, no Claude Code server is passed at all;
- it uses a transport other than stdio and streamable HTTP (`"type": "http"`) — SSE, for one — or has a
  `headersHelper`, or a field of the wrong type, or no `command` (stdio) or `url` (HTTP);
- a `${VAR}` in it has no `:-default` and `VAR` is not set in the launch's shell environment;
- its `url` has a `${VAR}` that the environment fills, carries credentials (`user:pass@`) or has a query string;
- an `env` entry has a name that cannot be a variable's, or an `env` or header value holds a NUL byte;
- an `env` entry names `TERM`, a `GIT_CONFIG_*` or an `OCTOBOARD_*` variable, at any value;
- an `env` entry names a variable that steers Codex itself — `CODEX_*`, `OPENAI_*`, `RUST_LOG`, `RUST_BACKTRACE`,
  `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` in either letter case, `SSL_CERT_FILE`, `SSL_CERT_DIR`,
  `NODE_OPTIONS`, `DYLD_*`, `LD_*` — at a value other than the one the launch already gives it;
- an `env` entry would give a variable a value other than the one the user's shell, the launch (`HERDR_ENV=1`, for one;
  see "Codex" in `docs/product/per-agent-launch-specifics.md`) or a server passed before it gives it.

**What reaches Codex's command line.** A stdio server's `command`, `args` and `cwd`, with their variables expanded, and
an HTTP server's `url` are on Codex's own argv, which other users of the machine can list; `command` and `args` become
the server's own argv when Codex starts it anyway, as under Claude Code. Header values and `env` values are kept off
it: each header value is put in the Codex process's environment under a variable of Octoboard's own,
`OCTOBOARD_CLAUDE_MCP_<n>_<m>_TOKEN`, which the server's `env_http_headers` names; each `env` entry is passed by name
through the server's `env_vars`, and an entry the user's shell does not already hold at that value is set, under its
own name, on the Codex process as a whole rather than on the server alone.

## Claude compatibility for Grok Build

Grok Build has Claude Code support of its own, for Claude Code's skills, rules, agents, MCP servers and hooks. While
Grok Build's Claude compatibility is on (see "Claude compatibility" in `docs/product/per-agent-settings.md`), every
launch, a resume and an account switch included, sets `GROK_CLAUDE_SKILLS_ENABLED`, `GROK_CLAUDE_RULES_ENABLED`,
`GROK_CLAUDE_AGENTS_ENABLED`, `GROK_CLAUDE_MCPS_ENABLED` and `GROK_CLAUDE_HOOKS_ENABLED` to `true`, which outrank a
`false` for any of them in Grok's configuration file or the user's shell — except `GROK_CLAUDE_MCPS_ENABLED` in the case
below. While it is off, none of them is set by Octoboard, and Grok follows its own configuration and whatever the
user's shell exports; Grok's own Claude Code support is on unless its configuration turns it off, so a Grok Build
session may still load Claude Code's configuration with the switch off. Nothing is written into the user's Grok
configuration for it.

**Claude Code's agents.** Grok reads `.claude/agents` of the user's home and of each directory from the working directory
up to the repository root by itself. `GROK_CLAUDE_AGENTS_ENABLED` does not change that (Grok Build 1.0.92): Grok reports
the setting as off and starts the agents all the same. So a session with the switch off has them too, but on the model of
the agent that starts them, since Grok knows none of Claude's models, and without what follows. With the switch on, the
launch adds to them in the session's copy of Grok's `config.toml`, never in the agents' files:

| In the agent's file | What becomes of it |
|---|---|
| `model`: `haiku`, `sonnet`, `opus` or `fable`, or a full Claude model id naming one of them | The agent runs on the model chosen for that tier (see "Models for agents in Grok Build" in `docs/product/per-agent-settings.md`) |
| `model`: a model Grok offers | The agent runs on it |
| `model`: any other | The agent runs on the model of the agent that starts it, and the user is told |
| No `model`, or `inherit` | The agent runs on the model of the agent that starts it |
| `effort` | Applied, as the nearest one the model takes |
| `tools` | Enforced where Grok can hold the agent to exactly these. Tools of a kind the list has no use for (editing files, the shell, MCP) are taken away; what is left is said in words |
| `disallowedTools`, `permissionMode: plan` | Said in words, unless `tools` leaves them out already |
| `hooks`, `skills` | Grok's own: the hooks run and the skills are read |

What is said in words stands before the agent's own instructions (see "What a given agent is told" above). What the
user's own Grok configuration says of an agent by name (its model, a role, that it is turned off) stays as it is, and so
does a role of its name in a file, in `roles` of the Grok home or in `.grok/roles` of the working directory. Where a
link leads that `.grok/roles` out of the project, any agent may have a role there, so nothing is laid over one: all are
written into `claude-compat`, described below.

Some of these agents Grok does not start: its reading of an agent's file is stricter than Claude Code's, and drops one,
without a word, whose description holds `: ` outside quotes, say; it does not look below an `agents` directory, nor in a
`CLAUDE_CONFIG_DIR` that is not `~/.claude`; it goes by the file's name where that is not the agent's; and it does not
start one that may edit files but not read them. An agent like these, and one whose name Grok has from another place
first (an agent built in, a nearer one of the project's, one of `.grok/agents` in the same directory, or for an agent of
the user's one of the user's Grok agents), is written for the launch into a plugin of the session's own named
`claude-compat`, and started as `claude-compat:<name>`. There its hooks do not run, which it is told, and its `skills`
it is told to read; what `disallowedTools` names, and under `permissionMode: plan` editing files, is taken away where
Grok has a tool for it, and said in words otherwise. The name Grok lists in vain for such a file is turned off for the
session, unless another agent goes by it.

Of the plugins turned on in Claude Code, Grok loads by itself only those the user's own `~/.claude/settings.json` turns
on, and none of these either once the user has gone through Grok's `/import-claude`; what `[plugins] enabled` of Grok's
configuration names it loads in any case. Only where that is certain are the agents of such a plugin left to Grok and
added to as above. The agents of any other are written into `claude-compat` too: of one the project's settings turn on,
of one installed more than once, of one whose name a plugin in the Grok home has, and of all while the project has
plugins, names a marketplace of its own, or has a `.grok/config.toml` that a link leads out of the project or that
cannot be read. The exception is an agent that a plugin of the same name in the session's extension library has as well:
the library's plugin takes the place of Claude Code's, as any in the Grok home does by Grok's own rule, so the library's
agent is given, and Claude Code's is left out and reported. This differs from Codex, where the user's Claude Code
configuration wins over the library. A plugin that `[plugins] disabled` of Grok's configuration turns off, the user's or
the project's, by name or by Grok's id for it, stays off: its agents are not given. Nothing else in the project's
`[plugins]` table changes which of them Grok loads. Where Grok loads one whose agents were written all the same, they
are there twice, under Grok's name for them without what is described here.

An agent of the project that a link leads out of the project to is not taken, but one Grok finds in its place it follows
by itself; so it does with a whole `agents` directory that is such a link, which is not reported. Octoboard does not
look where the link leads, since Grok has not yet asked whether the folder is trusted; as the directory may hold any
name, the agents that come after it are written into `claude-compat`. One that cannot be read, whose name no file can
have, or whose name another in the plugin has, letter case aside, is left out and reported (`items_skipped` in
`docs/product/standing-session-notices.md`).

**Claude Code's MCP servers when Claude Code reads another config file.** Grok always reads Claude Code's MCP servers
from `$HOME/.claude.json` and ignores `CLAUDE_CONFIG_DIR`. When the global config file Claude Code itself reads — the
`.claude.json` inside a `CLAUDE_CONFIG_DIR` the user's shell exports — is another file than `$HOME/.claude.json`,
Octoboard gives Grok Claude Code's servers itself: it adds them, gathered as for Codex (see "Claude compatibility for
Codex" above: user, approved project and local scope, less the disabled ones), to the session's copy of Grok's
`config.toml` (see "The per-session Grok home" in `docs/product/per-agent-launch-specifics.md`), and sets
`GROK_CLAUDE_MCPS_ENABLED` to `false`, the other four variables staying `true`. The variable is set to `false` only once
the servers are in the copy: a copy that cannot be read, parsed or replaced is left as it is and the variable stays
`true`, so Grok goes on reading `$HOME/.claude.json` itself. Where Claude Code reads `$HOME/.claude.json`, or the shell
exports no `CLAUDE_CONFIG_DIR`, nothing is added and Grok reads the servers itself.

The servers are written as Grok's own `[mcp_servers.<name>]` tables under the rules of "Codex compatibility for Grok
Build" below — what Grok defines itself stands, a literal `env` or header value goes into the Grok process's
environment, as `OCTOBOARD_CLAUDE_MCP_<n>_<m>`, rather than into the file — except that a `${VAR}` reference in a
Claude Code server is left to Grok to expand rather than settled against the launch's environment. An SSE server is
written with its `url` and `headers` like a streamable HTTP one.

Grok's own reading of a project's `.mcp.json` is left on in both cases, and Grok does not apply Claude Code's approvals
of project servers there, so a project's `.mcp.json` server can reach a Grok Build session from there as well, whether
or not Claude Code has approved it.

## What Codex offers

While Codex compatibility is on for Claude Code or Grok Build, the launch reads Codex's configuration from the Codex
home of Codex's default account as the launch's shell environment resolves it: a `CODEX_HOME` the user's shell
exports, else `~/.codex`. Codex's files are read, never written.

### Codex's MCP servers

The servers are the `[mcp_servers]` tables of the Codex home's `config.toml`, layered under the project's
`.codex/config.toml` files from the repository root (the nearest directory holding `.git`; the working directory alone
outside a repository) down to the working directory, the nearest winning and tables merging as Codex merges them.

**A project directory's file counts only where Codex trusts that directory.** Each directory from the repository root
down to the working directory is decided on its own, as Codex 0.166 decides it, and before any of the project's files is
read, so a broken file in an untrusted directory changes nothing. The directory's own entry
`projects."<directory>"` in the Codex home's `config.toml` decides; without one, the entry of the repository's top (for
a linked worktree, the worktree's own top); without that, the entry of the main repository's root. The first of these
entries that has a `trust_level` decides, and only `"trusted"` trusts; an entry without a `trust_level` is passed over,
and no entry at all is untrusted. So:

| Recorded in the Codex home's `config.toml` | Layers that count |
|---|---|
| Repository trusted, a subdirectory untrusted | The repository root's only |
| Repository trusted, a subdirectory with an entry that has no `trust_level` | Both |
| Repository untrusted, a subdirectory trusted | The subdirectory's only |
| A linked worktree trusted, its main repository not recorded | The worktree's, at every level |
| The main repository trusted, a linked worktree of it untrusted | None |
| Only a directory above the repository trusted | None |

The home's own servers count whatever the trust. When a file in play — the home's `config.toml` or a trusted
directory's file — exists but cannot be read or parsed, no Codex server is passed at all.

**A server is left out whole** when:

- it is `enabled = false`;
- it has a `cwd`, `enabled_tools` or `disabled_tools`, which the consuming agent's configuration cannot express;
- it is neither stdio (`command`) nor streamable HTTP (`url`), or has a field of the wrong type;
- its `command`, an `args` entry or its `url` holds `${`;
- a literal `env` or `http_headers` value holds `${`, which the consuming agent would expand where Codex does not;
- an `env_vars` or `env_http_headers` entry names something that cannot be an environment variable;
- its `bearer_token_env_var` names a variable the launch's shell environment does not hold;
- or the consuming agent's own rules leave it out (see "Codex compatibility for Claude Code" and "Codex compatibility
  for Grok Build" below).

**Variables the server reads from the user's environment** are passed as references the consuming agent expands from
its own environment: each `env_vars` name as an `env` entry `${NAME}`, each `env_http_headers` header as `${NAME}`, and
`bearer_token_env_var` as an `Authorization: Bearer ${NAME}` header. An `env_vars` entry or an `env_http_headers`
header whose variable the launch's shell environment does not hold is dropped, as Codex would not forward it, and the
rest of the server is still passed.

**Literal `env` and `http_headers` values stay off the agent's command line** and out of any file: each goes into the
consuming agent's process environment as `OCTOBOARD_CODEX_MCP_<n>_<m>`, and the server refers to that variable. `<n>`
is the server's position among all of Codex's servers, sorted by name with the left-out ones included, and `<m>` the
entry's position within its `env` or headers. Like the rest of the agent's environment, these variables are visible to
the commands the session runs. A server's `command`, `args` and `url` are on the agent's command line or in its
configuration as they are.

### Codex's skills and custom prompts

**Skills** are the directories holding a `SKILL.md` directly under these roots, nearest first: the `.codex/skills` and
`.agents/skills` of the working directory and of each directory above it up to the repository root — a directory's only
where Codex trusts that directory, as for its `config.toml` layer above, so an untrusted repository offers no skill —
then the Codex home's `skills`, then `~/.agents/skills`. A skill is named by its directory, a name is offered once, at
its nearest place, and directories whose names start with a dot are skipped. A skill the home's `config.toml` turns off
(a `[[skills.config]]` entry with `enabled = false` naming its `SKILL.md`) is left out, and a farther skill of the same
name is then offered in its place; with the home's `config.toml` unreadable, no skill is offered. Codex itself differs:
it loads a project's skills with or without trust, finds a `SKILL.md` at any depth under a root, names a skill by its
front matter, lists two skills of one name both, and reads the `[[skills.config]]` entries of a project's own
`config.toml`, which are not read here.

**Custom prompts** are the Markdown files directly in the Codex home's `prompts` directory, each named by its file.

### Codex's agents

Codex calls the agents it can start for a task agent roles. They are found afresh at every launch, in the Codex home and
in the `.codex` directories from the repository root down to the working directory, a directory's only where Codex trusts
that directory: the `[agents.<name>]` tables of the `config.toml` there, and the TOML files at any depth of its `agents`
directory. Which of them count is what Codex itself would load:

- of two agents of one name, the one nearest the working directory is taken, the home's last; it takes from the farther
  one the description or the file it does not state itself. In one place the tables come before the files and the first is
  taken. The other is not reported, as Codex would not use it either;
- a file Codex passes over as malformed is passed over here: one that is no TOML, holds a value of the wrong type in a
  field known here, or lacks a name, a description or, in `agents`, instructions. A field unknown here may be one a
  newer Codex takes, so the agent is given all the same, with a word on it in its instructions (below);
- a file that is too large, is no text or cannot be read is left out and reported, by its table's key, or by its own
  name where it lies in `agents`. It takes no part in which of two agents of one name is taken, and neither does a
  directory in `agents` that a link leads out of the project to, which is reported by its name;
- where a link leads out of the project to one of the project's `config.toml` files, that `.codex` directory gives no
  agent and the file is reported; the others and the home give theirs;
- while one of the `config.toml` files is one Codex refuses to start with, there are none.

An agent is described to the consuming agent with its name, description and instructions, its effort, and which of Codex's
model families its model is of (Luna, Terra, Sol or Astra), whatever the version; what an agent of a family runs on is the
consuming agent's to say. Settings that restrict it become words in its
instructions, since the consuming agent enforces none of them; every other setting is dropped:

| In the agent's file | What its instructions say |
|---|---|
| `sandbox_mode = "read-only"`, or `default_permissions = ":read-only"` | Only read and plan |
| `sandbox_mode = "workspace-write"`, or `default_permissions = ":workspace"` | Change no file outside the working directory, the `writable_roots` and the temporary directories |
| Any of these, but `workspace-write` with `network_access = true` | Run no command that uses the network, as Codex gives none by default |
| `default_permissions` naming a profile of the user's own | Read that profile, in the agent's file or the Codex home's `config.toml`, and do nothing it does not allow |
| `web_search = "disabled"` | Do not search the web |
| `shell_tool = false` in `[features]` | Run no command |
| A field unknown here | It may be a restriction: read it in the agent's file and keep to it |

### The Codex compatibility instructions

A "Codex compatibility" section is added to the consuming agent's role description (after it). It names the
user-level Codex configuration directory (the Codex home above) and the project-level configuration — the
`AGENTS.override.md` and `AGENTS.md` files from the repository root down to the paths the task touches, and the
`.codex/` directories on the way — and tells the agent:

- that Codex's MCP servers and skills have already been added, so it is not to set them up itself, and how to use
  Codex's custom prompts: as the commands the agent lists them as where it does (see "Codex compatibility for Claude
  Code" below), otherwise by reading a prompt's file when the user asks for it by name; a prompt's named `$KEY`
  placeholders are not filled in, so the agent asks the user for their values or takes them from the request;
- before planning or changing any file, to read what the task needs: the user-level `AGENTS.override.md`, else
  `AGENTS.md`, then each directory's `AGENTS.override.md`, else its `AGENTS.md`, from the repository root down to each
  path the task touches; the `rules/*.rules` files of the user-level and project `.codex/` directories; the hooks
  (`hooks.json` and the `[hooks]` tables of `config.toml`); Codex's agents, the files of the `agents` directories and
  the `[agents]` tables, only when a rule asks for delegation or one is named; and the documentation the instruction
  files point to;
- to carry out Codex's configuration by intent with its own mechanisms: a rule that forbids a command prefix acts as a
  deny and one that prompts as an ask, both applying in full, and a blocking hook as a restriction, none of them lifted
  by agreement in the conversation; other hooks to be carried out by intent at the moment they would run; a Codex agent
  to map onto a subagent only when a Codex rule requires delegation, or a skill or the user calls for it; Codex's
  `approval_policy` and `sandbox_mode` not adopted, the session's own permission mode applying;
- not to modify `.codex/` or create migrated copies or project-level configuration of its own unless asked;
- that system, developer and user instructions and the agent's own instruction files outrank the section, except that
  a Codex-side restriction holds against a conflicting user instruction, and that between `AGENTS.md` files the nearer
  one wins and an `AGENTS.override.md` replaces the `AGENTS.md` beside it;
- to say in one sentence which kinds of Codex rules it adopted and carry on with the task.

Where at least one of Codex's agents was given to the consuming agent, the section says instead that they are among
those it can start, under which names, and to look for a definition only when one is named that it does not have.

## Codex compatibility for Claude Code

While Claude Code's Codex compatibility is on (see "Codex compatibility" in `docs/product/per-agent-settings.md`), every
launch, a resume and an account switch included, gives Claude Code four things from what Codex offers (see "What Codex
offers" above); while it is off, it gives none of them.

**Codex's MCP servers** are added to the launch's `--mcp-config`, beside Octoboard's own server. A server given that way
would replace a server of the same name Claude Code defines itself, so a Codex server is also left out when Claude Code
defines its name: in the global config file the session's Claude Code reads (user and local scope; see "Claude Code" in
`docs/product/per-agent-launch-specifics.md` for which file that is) or in a `.mcp.json` from the working directory up,
approved and enabled or not. When one of those files exists but cannot be read or parsed, no Codex server is added. A
server named `octoboard`, or whose name holds anything but ASCII letters, digits, `-` and `_`, is left out too.

**Codex's skills and custom prompts** are given as a Claude Code plugin named `codex-compat`, a directory of the
session's own passed with `--plugin-dir`, and only when there is at least one skill, prompt or agent to give. It holds a
link to each skill's directory, and a link to each prompt's file, or a copy of it on a host that makes no file links.
Skills are invoked as `codex-compat:<skill>` and prompts as `/codex-compat:<name>`, `<name>` being the prompt's file
name without `.md`. The plugin is not named `codex`, the name of the Claude Code plugin OpenAI ships.

**Codex's agents** (see "Codex's agents" above) join that plugin, each as a file written for the launch, so Claude Code
starts them as `codex-compat:<name>` beside the user's own agents, none of which they can replace. An agent runs on the
model Claude Code's settings give for the family it names (see "Models for Codex agents" in
`docs/product/per-agent-settings.md`), on its own effort where Claude Code has one of that name, and on the instructions
of its file, followed by what it is told beside them (see "What a given agent is told" above); Claude Code enforces none
of its limits. One that names no model runs on the model of the agent that starts it, and so does one whose model is of
no known family, which the session says (`agent_models_unmatched` in `docs/product/standing-session-notices.md`). An
agent of the project that a link leads out of the project to, one that cannot be read, and one with a name longer than
Claude Code's 256 characters, are left out and reported (`items_skipped`). `${CLAUDE_PLUGIN_ROOT}` in an agent's
instructions is replaced by Claude Code, as in any plugin's.

**The Codex compatibility instructions** (see "The Codex compatibility instructions" above) are appended to the role
description Octoboard passes with `--append-system-prompt`.

## Codex compatibility for Grok Build

While Grok Build's Codex compatibility is on (see "Codex compatibility" in `docs/product/per-agent-settings.md`), every
launch, a resume and an account switch included, gives Grok Build Codex's MCP servers, skills and agents in the
session's own Grok home and its copy of Grok's `config.toml` (see "The per-session Grok home" in
`docs/product/per-agent-launch-specifics.md`), and the Codex compatibility instructions; while it is off, it gives none
of them. What is added to the copy is never carried back to the user's own `config.toml`, a linked one included. A copy
that cannot be read or parsed is left as it is, and the launch goes on without Codex's servers, skills and agents; one
that cannot be replaced is left as it was.

**Codex's MCP servers** become `[mcp_servers.<name>]` tables of the copy: `command`, `args` and `env` for a stdio
server, `url` and `headers` for a remote one. Grok expands `${NAME}` and `${NAME:-default}` in `args`, `env` values and
header values, so the references of "Codex's MCP servers" above are written as they are, and the
`OCTOBOARD_CODEX_MCP_<n>_<m>` variables go into the Grok process's environment. What may stay in the copy, which is
readable by its owner alone, is the literal text of a value that mixes text with a reference and the default of a
`${NAME:-default}`. A Codex server is also left out when:

- Grok defines its name itself: in the copy of the user's configuration, Octoboard's own `octoboard` server included,
  or in a project's `.grok/config.toml` from the working directory up to the repository root. When such a project file
  exists but cannot be read or parsed, no Codex server is added;
- Claude Code has a server of that name while Grok Build's Claude compatibility is also on, whether Octoboard gives
  Claude Code's servers (see "Claude compatibility for Grok Build" above) or Grok reads them itself: Claude Code's
  server keeps the name;
- its name holds anything but ASCII letters, digits, `-` and `_`.

**Codex's skills** are linked, one directory each, into a directory of the session's own, which is added to the copy's
`[skills] paths` after the paths the user's configuration already lists (the `[skills]` table is created where there is
none). The skills under an `.agents/skills` root, the project's and `~/.agents/skills`, are left out of it, since Grok
reads those roots itself. Codex's custom prompts are not given as commands, since Grok does not load commands from a
skills path; the instructions tell the agent to read a prompt's file when the user asks for it by name.

**Codex's agents** (see "Codex's agents" above) are written for the launch into a plugin of the session's own named
`codex-compat`, so Grok starts them as `codex-compat:<name>` beside its own agents, none of which they can replace. An
agent runs on the model Grok Build's settings give for the family it names (see "Models for agents in Grok Build" in
`docs/product/per-agent-settings.md`), on the nearest effort that model takes, and on the instructions of its file,
followed by what it is told beside them (see "What a given agent is told" above). A read-only agent loses Grok's tools
for editing files and keeps the shell and MCP, which it needs for looking; that it is to change nothing by those either
is said in words. One that names no model, or one that could not be matched, which the session says
(`agent_models_unmatched`), runs on the model of the agent that starts it. What is left out and reported is what is for
`claude-compat`, under "Claude compatibility for Grok Build" above.

**The Codex compatibility instructions** are appended to the role description Octoboard passes with `--rules`. Grok
keeps the `--rules` a session was first started with, so turning the switch on or off changes a resumed session's MCP
servers, skills and agents but not its instructions.

## Compatibility for Pi, Qwen Code, GitHub Copilot CLI, Antigravity CLI and OpenCode

- **Pi** discovers `AGENTS.md` with a native fallback to `CLAUDE.md`. On Pi 1.5.2, `--no-context-files` removes both, so Octoboard offers no separate Claude compatibility switch.
- **Qwen Code** can include Claude Code's instruction filename through a per-launch setting. Qwen Code also
  discovers shared `AGENTS.md` and `.agents/skills` natively.
- **GitHub Copilot CLI** discovers Claude configuration natively. On GitHub Copilot CLI 1.0.114, `--no-custom-instructions` drops the injected role and the instruction files together and still loads Claude skills, agents and commands. Octoboard offers no separate Claude compatibility switch.
- **Antigravity CLI** reads `AGENTS.md` and `GEMINI.md` natively. Its explicit `plugin import` command changes the user configuration. The CLI exposes no per-launch compatibility control, so Octoboard offers no extra switch.
- **OpenCode** has a per-launch switch for Claude Code instructions, skills and agents. It applies to the session's own
  OpenCode only: a command the session runs gets the user's shell's own values of OpenCode's Claude compatibility
  variables (`OPENCODE_DISABLE_CLAUDE_CODE`, `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT`,
  `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS`) back, and none of those the shell does not set, never an empty value, which
  OpenCode's configuration refuses.

### Claude Code's agents in OpenCode

OpenCode reads Claude Code's instructions and skills by itself, and none of its agents. With the switch on, every launch
gives it those Claude Code would have in the session's directory, the enabled Claude Code plugins' included, for that
session alone. They are found as for Codex (see "Claude Code's agents" above), the first of two of one name being given,
and are started under their own names, a plugin's as `<plugin>:<agent>`:

| In the agent's file | What becomes of it |
|---|---|
| `model`: `haiku`, `sonnet`, `opus` or `fable`, or a full Claude model id naming one of them | The agent runs on the family chosen for that tier (see "Models for Claude agents in OpenCode" in `docs/product/per-agent-settings.md`), found as it is started |
| `model`: any other | The agent runs on the model of the agent that starts it, and the user is told |
| No `model`, or `inherit` | The agent runs on the model of the agent that starts it |
| `effort` | Applied where the model has an effort of that name, else the starting agent's |
| `tools` | Enforced: the agent has these alone, and of an MCP server or tool it names, that. A tool OpenCode does not have is left out |
| `disallowedTools` | Enforced. OpenCode has one permission for changing files, so `Write` or `Edit` alone takes away both |
| A part of a tool, as `Bash(git *)`, or a disallowed tool of no kind OpenCode has | Said in words; a part in `tools` gives the whole tool |
| `permissionMode: plan` | Editing files is taken away; that the agent is to change nothing is said in words |
| `skills` | The agent is told to read them, and may where `tools` would not let it |
| `hooks` | Not run, which the agent is told |

A limit only ever takes away. What the user's own OpenCode configuration denies stays denied, and what it asks about, or
Octoboard's **Ask** approval does, is asked about for these agents too, listed in `tools` or not. On OpenCode 2 an agent
limited by `tools` has no `execute`, the tool that runs code calling other tools.

OpenCode's permissions know an MCP tool by one name, `<server>_<tool>`, so an agent allowed the whole of a server `kit`
has the tools of a server named `kit_extra` as well. The user's own rules for those hold, and naming the single tools in
`tools` keeps to `kit`'s.

An agent whose name OpenCode or the user's OpenCode configuration has already is left out, as is one of a name another
given to the session has, one whose name OpenCode cannot take (`constructor`, `toString` and the like), one of the
project's that a link leads out of the project to, and one whose file cannot be read; the session says so
(`items_skipped` in `docs/product/standing-session-notices.md`). The launch waits up to ten seconds for OpenCode to load
the agents, which takes about one. Where it has not by then, the session starts and the same notice names those that may
be missing. Where OpenCode's server exits before it has told of them, the session starts in an ordinary terminal, which
loads the agents itself, and the notice tells only of what was known before OpenCode started. So it does in a session
whose shell sets `OPENCODE_SERVER_PASSWORD`, which starts without that wait. An agent the user adds under one of these
names while an OpenCode 2 session runs takes that agent's place. Agents of the extension library's plugins, and Claude
Code's commands, are not given to OpenCode.
