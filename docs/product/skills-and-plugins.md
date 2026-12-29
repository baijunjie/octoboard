# Skills and plugins

Octoboard keeps a library of skills and plugins of its own and hands each to the sessions its rules pick, whatever
their agent or account. A **skill** is a directory holding a `SKILL.md`; a **plugin** is a directory with a plugin
manifest, which may hold skills (see "A plugin's skills" below), MCP servers, and, for the agents that load a plugin
whole, hooks, agents and commands. Each skill or plugin in the library is a **package**: a
standalone skill is a package of its own, and a plugin is one package with every skill it holds. A **connector** is a
third kind of package: one standalone MCP server defined in Octoboard, a local command or a remote server, with no files
and no versions (see "Connectors" below).

Nothing of the library is written into a project or into an agent account's configuration directory: every package
is given to a session per launch, the way the rest of Octoboard's additions are (see "What is injected on every
launch" in `docs/product/launching-agents.md`), so one installed package reaches every account and every agent its
rules allow. Octoboard fetches and installs packages itself; it never runs an agent's own plugin or marketplace
command. The library lives under `~/.octoboard/extensions/` (see `docs/product/files-octoboard-owns.md`).

The user manages the library in Settings' **Extensions** section (see
`docs/product/skills-and-plugins-settings.md`); a hub session can too, through its tools and with the user's
approval (see `docs/product/skill-and-plugin-tools.md`). Marketplaces, versions and updates are in
`docs/product/plugin-marketplaces-and-updates.md`.

## Where a package comes from

Each package has an **origin**:

- **Built in**: shipped with Octoboard and versioned with the application (see "The built-in orchestration plugin"
  below).
- **Imported**: from a folder or a zip archive on the daemon's host, or from a git repository (see
  `docs/product/importing-skills-and-plugins.md`).
- **From a marketplace**: installed from a plugin marketplace the user added (see
  `docs/product/plugin-marketplaces-and-updates.md`). It keeps the name of its marketplace after that marketplace is
  removed.
- **Created**: a connector, created in Octoboard, whichever way it was made (see "Connectors" below).

A package has a name, an optional description, the skills its current version holds (for a plugin, each skill's name,
directory and description, as its `SKILL.md` states them, the name else its directory's; for a standalone skill, its
one skill, named as its `SKILL.md` states, else after the package), and its version, where one is stated (see
"Versions" in `docs/product/plugin-marketplaces-and-updates.md`). A package's files are never edited once stored: no
operation writes into them, and they can only be read.

Names are unique per origin, compared without regard to case: two imported packages cannot share a name, nor can two
packages of one marketplace, while two marketplaces may each offer a plugin of one name. A name, and a version, is 1 to
64 ASCII letters, digits, `.`, `_` and `-` (a version also `+`), starting with a letter or digit; a name is also not one
Windows reserves for a device. A connector's name is the name sessions know its MCP server by: 1 to 64 ASCII letters,
digits, `-` and `_`, never `octoboard` (Octoboard's own server), and unique among connectors, compared without regard to
case.

## A plugin's skills

The skills a plugin holds are each directory directly below its `skills/` that holds a `SKILL.md` (one level), then
those its manifest's `skills` names: a path, or a list of paths, below the plugin, each either a skill's directory (one
holding a `SKILL.md`) or a directory whose child directories holding a `SKILL.md` are skills. A path that is absolute,
climbs out with `..`, or leads out of the plugin through a link is ignored, and a directory reached twice counts once.
They are read when a version is stored, and are what Settings lists, what can be turned off one by one, and what a
launch gives.

## Deleting a skill or plugin

Deleting a package, which Settings calls uninstalling for one from a marketplace, removes it whole: its record, its rules and every stored version, at once, the versions running
sessions were given included; for a connector, its record, its rules, and its secrets and OAuth sign-in, wherever they
are kept (see "Connectors" below); for a plugin, also what its MCP servers were given, their values, secrets and sign-ins (see
"Configuring a plugin's MCP server" below). Sessions launched afterwards are no longer given it. A built-in package
cannot be deleted; turning it off stops it reaching sessions instead (see "Turning skills and plugins on and off"
below).

## Turning skills and plugins on and off

Every package can be turned off and on again, a built-in one included: a standalone skill as one, and a plugin as a
whole. A package that is off reaches no session, whatever its rules say, and keeps its rules for when it is turned on
again.

**A plugin's skills can also be turned off one by one.** A skill turned off is left out of what a launch is given,
whichever way the agent takes it (see "What each agent is given" below), while the plugin's MCP servers and the rest of
it are given as before, so a plugin with every skill off is still given. Which skills are off is kept by skill name,
across the plugin's updates; a name no skill of the current version bears does nothing. While the plugin itself is
off, none of its skills reaches a session, whatever its own state; that state is kept for when the plugin is turned on
again.

**A plugin's MCP servers can be turned off one by one too.** A server turned off is left out of what a launch is
given, whichever way the agent takes it: it is not added to the launch's MCP configuration, and an agent that loads the
plugin whole is given a copy of the plugin that does not declare it (see "Plugin MCP servers" below). The rest of the
plugin, its other servers and its skills, is given as before. Which servers are off is kept by server name, beside the
plugin's turned-off skills and across its updates; a name no server of the current version declares does nothing, and
applies again to a later version that declares it. While the plugin itself is off, none of its servers reaches a
session, whatever its own state.

Like every change to the library, this reaches only sessions launched afterwards (see "When a change reaches
sessions" below).

## Assignment rules

A package reaches the sessions its **rules** match. Each rule matches sessions on three counts:

- **Workspace**: every workspace, or any set of workspaces. A package whose only rules name some workspaces is invisible to the others.
- **Sessions**: hub sessions, project sessions, or both.
- **Agents**: every agent, or a chosen set of agents.

A session is given a package when **any** of its rules matches it. A package with no rule reaches no session. A package
has at most **32** rules.

**The default rule.** A package that is imported or installed from a marketplace, and a connector that is created, is
given one rule matching hub and project sessions of every workspace and every agent, so it reaches every session
until its rules are changed. A hub session's tool call that installs, imports or creates may give rules of its own
instead, in the same approval (see `docs/product/skill-and-plugin-tools.md`); a connector a configuration import
creates has the document's rules (see "Importing connectors" in `docs/product/configuration-export-and-import.md`). An update keeps the package's rules. A built-in package has default rules of
its own (see "The built-in orchestration plugin" below).

**Rules are replaced whole, and never over a change not seen.** A package's rules carry a revision that moves on at
each change. A save that was based on rules since changed elsewhere is refused, and nothing is changed: the rules
dialog keeps the user's edits and offers to reload the current rules (see "The Rules dialog" in
`docs/product/skills-and-plugins-settings.md`).

**Deleting a workspace takes it out of the rules that name it**, and moves the revision of each package that had one on, as a
change of its rules does. A rule that named only that workspace is deleted, so a package whose every rule did is then left with none, reaching no session.
A rule naming a workspace that is gone (one held in an open rules dialog) is shown as a deleted workspace.

## When a change reaches sessions

Every launch of a session — a new one, a resume, a restart for an account switch or a model change — resolves the
packages its rules match afresh and gives the session the current version of each. A running session keeps what its
launch was given: a change to the library (an import, an install, an update, a deletion, turning something on or off,
new rules, creating or changing a connector, setting or clearing its secret, configuring a plugin's MCP server) reaches
**new and restarted sessions only**; signing a connector or a plugin's server in is the exception (see "Connectors that
sign in with OAuth" below). A session launched with an earlier version keeps that version's
files until it is archived (see "Versions" in `docs/product/plugin-marketplaces-and-updates.md`); a deletion is the
exception, which removes them at once.

## What each agent is given

What a session's agent takes of its packages, and how, is declared by its provider for five kinds of content:

- **Skills**, a standalone skill's or a plugin's.
- **Plugin MCP servers**, the MCP servers a plugin declares.
- **Plugin agents**, the agents a plugin holds.
- **Plugin commands**, the commands a plugin holds, which the user runs by name.
- **Whole plugins**: a plugin as a whole, its hooks, agents and commands included.

Each is **native** (the agent takes it through a per-launch way in of its own), **fallback** (Octoboard's fallback, for
skills the skill index below), or **not supported** (the agent's sessions go without it). A plugin's agents, hooks and
commands have no fallback.

### Support by agent

| Agent | Skills | Plugin MCP servers | Plugin agents | Plugin commands | Whole plugins | Overrides the account's server | How the launch gives them |
|---|---|---|---|---|---|---|---|
| Claude Code | Native | Native | Native | Native | Native | Yes | The library's skills as one plugin, `octoboard-skills`, and each plugin whole, each with `--plugin-dir`; a plugin's servers come with it. Connectors in `--mcp-config`; a plugin's server wins by `deniedMcpServers` in the launch's settings |
| GitHub Copilot CLI | Native | Native | Native | Native | Native | Yes | As Claude Code; each plugin is given with Claude Code's manifest, which Copilot reads. Connectors in `--additional-mcp-config` |
| Grok Build | Native | Native | Native | Native | Native | Yes | Skills in `[skills] paths` of the session's copy of `config.toml`; each plugin as a link in the per-session Grok home's `plugins/`, enabled by the name its manifest states (else its package's) in that copy, which is not written back (see "The per-session Grok home" in `docs/product/per-agent-launch-specifics.md`); of two plugins of one name, from two marketplaces, only the first is given. Connectors and the plugins' servers as `[mcp_servers.<name>]` tables of that copy. A plugin's agents, see "Grok Build's agents" below |
| Qwen Code | Native | Native | Not supported | Not supported | Not supported | Yes | Skills in `skills.directories` of the launch's system settings; plugin servers and connectors in the launch's MCP configuration (`--mcp-config`) |
| Pi | Native | Native | Not supported | Not supported | Not supported | No | Each skill with `--skill`; plugin servers and connectors registered by Octoboard's extension |
| OpenCode | Native | Native | Not supported | Not supported | Not supported | Yes | Octoboard's plugin adds the skills to `skills.paths` of the configuration OpenCode merged, beside the user's own; OpenCode 2 sessions get the skill index instead. Octoboard's plugin puts plugin servers and connectors into that configuration, each in place of the user's entry of its name; OpenCode 2 sessions get them in the launch's inline configuration |
| Antigravity CLI | Native | Native | Not supported | Not supported | Not supported | Yes | Skills in `config/skills` of the launch's own directory (below); plugin servers and connectors in the launch's MCP configuration, stdio servers only |
| Codex | Native | Native | Native | Native | Not supported | No | A plugin's agents as roles of Codex's own (see "Codex's agents" below), its commands as skills only the user invokes (see "Codex's commands" below); skills through the private app server its conversation view attaches to, else the skill index (see "Codex's skills" below); plugin servers and connectors as `-c mcp_servers.…` overrides, translated as Claude Code's servers are for Claude compatibility (see "Claude compatibility for Codex" in `docs/product/compatibility-between-agents.md`) |

**Overrides the account's server** says whether a launch can make a server the library gives win over a server of the
same name in the agent's own configuration (see "MCP servers of one name" below). Codex merges a launch's server into the
account's entry key by key (measured: a `-c` override can add or change a key of the account's table, never remove one,
so a URL over a command is refused), so the account's environment, working directory and tool list would stay in it;
Pi always prefers the user's own. For these two the account's server is kept, and the library's of that name is not
started.
OpenCode's **Yes** is measured on OpenCode 1; how OpenCode 2 handles an entry of the same name has not been measured.

Where an agent loads plugins whole, a plugin's skills, agents and servers come with the plugin and are given nowhere
else, so nothing is given twice. Such an agent is given a plugin that has skills turned off as a copy of it, made of
links to the plugin's entries without those skills, in the session's scratch directory; the library's files are
untouched and the copy goes with the scratch directory. A manifest whose `skills` reaches a skill turned off is written
in the copy without it: a path that is that skill's directory is dropped, and a directory of skills holding it is
replaced by the directories of its other skills; every other path, and a manifest reaching no skill turned off, stays as
it is. The skill picker lists the library's skills for an agent that names its skills in messages and takes them
natively (see "Claude Code's skills and commands" and "Codex's skills" in
`docs/product/session-skills.md`).

**Antigravity CLI's skills directory.** A launch given skills of the library makes `config/skills` of its private
directory its own: a link to each of the user's own skills and to each of the library's, the user's keeping a name both
have. A skill the agent creates in `config/skills` during such a session therefore lands in the launch's directory, not
the user's, and is gone when the next launch builds the directory afresh. A launch given none links the user's own
`config/skills` as it is.

### Codex's skills

Every launch with Octoboard's additions runs a private app server that its conversation view attaches to (see "Codex's
private app server" in `docs/product/per-agent-launch-specifics.md`). The launch gives that server the library's skills
as links in the session's scratch directory, before the conversation is opened or resumed, so they are Codex's own
skills in it: in its `$` picker, and loaded when named. With Claude compatibility on, the skills of the user's Claude
Code configuration go the same way, ahead of the library's (see "Claude compatibility for Codex" in
`docs/product/compatibility-between-agents.md`). Nothing is written in the project, the Codex home, Claude Code's
configuration or the library.

**Plugin skills** go by `$<plugin>:<skill>` even when the skill name is unique. For example, `$create:project-init`
and `$toolkit:project-init` can both be used in one session. The prefix is the same as for a plugin command.
For a library plugin it comes from the manifest, falling back to the package name. For a plugin enabled in Claude
Code it is the plugin key before `@`. Standalone skills keep their own names.

Codex reads ASCII letters and digits, `_`, `-` and `:` after `$`. In a plugin skill's full name, each other character
becomes `-`. If the result exceeds 64 characters or any part separated by `:` contains no ASCII letter or digit, the
skill follows the standalone naming rules instead. The fallback skill index uses the same names for library skills.
The model sees the full names of skills it can choose itself. References inside a skill's text stay as written.
When a plugin skill refers to another by its short name, the instructions tell the model to look under the same
plugin prefix first. The short name alone is no alias in a `$` mention.

Names are case-sensitive. Some skills are **left out**:

- one whose name Codex already has in this session, from the project or the account, since Codex loads neither of two
  skills of one name when a message names it. One turned off in Codex's configuration by its file does not hold its
  name;
- one with the name of another skill given to the session, the first being kept, so a library skill gives way to one of
  the Claude Code configuration. Where Codex does not accept the first, the next has its turn;
- one whose name Codex's configuration turns off;
- one Codex does not accept (it has no description, say), or that holds another skill whose name is in use, by Codex's
  own, by one given to the session or by one that another of these holds. The skills below one that is given are the
  session's too, and in the skill picker;
- one of the Claude Code configuration that Codex could not carry out, that cannot be read, or that a link leads out
  of the project to;
- one whose link or copy could not be made.

Most are linked. A skill whose `SKILL.md` is itself a link, which Codex does not read, and one whose name or policy
has to be stated for Codex, are given as a directory with a copy of the `SKILL.md` among links to the rest; where the
text refers to a path above the skill (`../`), the copy says where the skill's own directory is. A skill with
`disable-model-invocation: true`, the library's among them, is loaded only when the user names it: its directory has
an `agents/openai.yaml` that says so, with the rest of the skill's own file of that name. As Codex reads only ASCII
letters and digits, `_`, `-` and `:` in a name the user types, such a skill's name has `-` for every other character,
and one whose name leaves nothing to type is left out.

**Identical copies** of a skill under the same name count as one. A copy that gives way to Codex's own skill or to
another accepted skill adds nothing to the notice when the invocation policy and the entire skill directory match.
A skill only the user may invoke differs from one the model can choose. If the launch would add a user-only policy,
a match with Codex's own skill requires its `agents/openai.yaml` to match the policy file the launch would write.
Sharing a `SKILL.md` alone is insufficient. The comparison covers relative paths, empty directories and every file's
bytes, ignoring `.DS_Store` and `Thumbs.db` files. Both sides of all comparisons in one launch share a budget of
512 entries (including ignored files), 8 MiB and 250 ms of comparison time. A link inside a directory, a special file,
a read failure or an exceeded limit leaves the conflict in the notice. A nested skill whose name is in use still
causes its enclosing skill to be left out and reported.

The standing notice `items_skipped` lists the remaining omissions by name and reason (see "The banner" in
`docs/product/standing-session-notices.md`). It is worked out at each launch for that project and account.

A server that refuses the skills starts again with the skill index in its instructions and continues to carry the
session's messages. A launch without the server also has the index. In both cases the Claude compatibility section
sends Codex to find Claude Code's skills itself when the whole section fits (see "When Codex's instructions do not
fit the command line" in `docs/product/per-agent-launch-specifics.md`). A launch gives library skills only one way.
A resumed conversation keeps its original instructions. One begun with an index keeps it, and one begun without
does not get it when a resume falls back.

### Grok Build's agents

Grok Build starts a plugin's agents itself, as `<plugin>:<agent>`, but knows none of Claude's models and enforces few of
the limits a definition sets. So every launch adds to them, in the session's copy of `config.toml`, what it adds to the
agents of the user's Claude Code configuration with Claude compatibility on: the model chosen for the tier the agent
names, an effort that model takes, and its limits (see "Claude compatibility for Grok Build" in
`docs/product/compatibility-between-agents.md`). This does not depend on that switch. Nothing is added for a plugin that
is not given since another has its name, nor for one that `[plugins] disabled` of the user's or the project's Grok
configuration turns off. An agent Grok does not load from its file is given as `claude-compat:<plugin>-<agent>`; so is
every agent of a plugin whose name one in the project's `.claude/plugins` or `.grok/plugins` has or may have, since Grok
then loads the project's in its place, or neither while the folder is not trusted, and every agent where the project's
`.grok/roles` leads out of the project. A plugin of the name from a marketplace the project names is not looked for. As
in Claude Code, a plugin's agents run no hooks of their own.

### Codex's agents

Every launch with Octoboard's additions gives Codex the agents of the session's plugins as roles of its own, which it
can start for a task like its built-in ones; standalone skills hold none. An agent is a file of Claude Code's format in
the plugin's `agents`, or where the manifest's `agents` says, and its name is Claude Code's: `<plugin>:<agent>`, with
the subdirectories of `agents/` in between. One a link leads out of the plugin to is not read. With Claude compatibility
on, the agents of the user's Claude Code configuration go the same way, ahead of the library's (see "Claude Code's
agents" in `docs/product/compatibility-between-agents.md`); the library's do not depend on that switch. The role files
are written afresh at every launch in the session's scratch directory, and nothing is written in the project, the Codex
home, Claude Code's configuration or the library.

What a started agent has:

- **Instructions**: the agent's own text, followed by what every given agent is told (see "What a given agent is told"
  in `docs/product/compatibility-between-agents.md`) and, with Claude compatibility on, to read Claude Code's rules and
  restrictions before changing anything. Codex enforces none of the limits a definition sets: an agent meant to be
  read-only can still change files.
- **A model** of the family the user chose for the tier it names (see "Models for Claude agents" in
  `docs/product/per-agent-settings.md`): the newest the account offers, by the version in the id. The offer is read from
  the list Codex keeps in its home, without asking Codex. An agent that names no model, or `inherit`, runs on the model
  of the agent that starts it. So does one whose model is of no known tier, or whose family the account does not offer
  or Codex has no list for yet; no other family stands in, and the session carries the standing notice
  `agent_models_unmatched`.
- **An effort**: the one it declares, where its model takes that. Codex refuses to start an agent whose model does not
  take the effort in effect, so where the starting agent could run at one that model does not take and the definition
  gives none it takes, one is stated: the session's where the model takes it, else the nearest to it that the model
  takes, the lower of two as near, else, with no effort of the session's known, the model's default. The session's
  model and effort are its own settings', else those of the configuration Codex reads, a trusted project's before the
  home's.

An agent is **left out**, and listed in the notice `items_skipped`, where Codex already has a role of its name (built
in, or from the Codex configuration of the account or the project, the project's counting even where Codex does not
trust it yet, since a role given by the launch would silently replace it), where an agent given before it has the name,
where it is the project's and a link leads out of the project to it, or where its file is too large, is no text or
cannot be read. So is one whose name is a setting of Codex's `[agents]` table, such as `enabled`, which Codex would not
start with, and one the command line has no room for any more. In a project Codex does not trust, the names are read
only from files inside the project; a table that names a file outside it holds the name of its key. Where Codex refuses
to start with the agents all the same, the session starts without them and keeps its role and hooks (see "When Codex
exits as it starts" in `docs/product/per-agent-launch-specifics.md`).

### Codex's commands

The commands of the session's plugins go to Codex as skills of its own that only the user can invoke: each is in its `$`
picker and runs when the user's message names it, with what follows the name as its arguments, and the model is never
told of one. With Claude compatibility on, the commands of the user's Claude Code configuration go the same way, ahead
of the library's (see "Claude Code's commands" in `docs/product/compatibility-between-agents.md`); the library's do not
depend on that switch. They reach Codex with the skills, through its private app server, so a launch without that
server, or whose server refuses the skills, gives none.

A command is a file of Claude Code's format in the plugin's `commands`, or what the manifest's `commands` says in its
place: files, directories, or entries that name a file or hold the text themselves. One a link leads out of the plugin
to is not read. It is written afresh at every launch as a skill in the session's scratch directory:

- **Its name** is Claude Code's, `<plugin>:<command>`, with the subdirectories of `commands/` in between, so
  `commands/web/check.md` of the plugin `kit` runs as `$kit:web:check`. Codex reads no skill's name past a character
  other than an ASCII letter or digit, `_`, `-` and `:`, so each other character becomes `-` (`speckit.plan` runs as
  `$speckit-plan`).
- **Its description** is the one its file or its manifest entry states, else the first line of its text.
- **Its arguments** are filled into its text by the model, which is told in the skill how Claude Code does it for the
  placeholders this text holds: `$ARGUMENTS` is everything after the name as written, `$0` the first argument and `$1`
  the second, a quoted part counting as one, and so on by position or by the name the file gives them. They are filled
  in once, so an argument that looks like a placeholder stays as it is, and those that no placeholder takes are added at
  the end of the text.
- **A file its text names with `@`** is read by the model, relative to the session's working directory.
- **`allowed-tools`, `model` and the like** are ignored: it runs in the conversation, with its model and permissions.

Names are settled over skills and commands together, by the rules under "Codex's skills" above: Codex's own come first,
then the Claude Code configuration's skills, its commands, the library's skills and the library's commands. If a plugin
has a skill and a command with the same full name, the skill takes precedence. A command is **left out**, and listed
in the notice `items_skipped`, where its name is taken by one of these or turned off, where it runs shell commands
as it loads or sets hooks (see the table under "Claude Code's commands" in
`docs/product/compatibility-between-agents.md`), and where Codex cannot be told its name: one longer than 64 characters,
or a part of it without any ASCII letter or digit. One that the file keeps from the user (`user-invocable: false`) is not
given, and not told of.

### The skill index

A session whose agent takes skills through the fallback, or that takes them natively and could not be given them (Codex,
OpenCode 2), has the **skill index** in its role description, a hub
session's included (see "What is injected on every launch" in `docs/product/launching-agents.md`). It lists each skill
by name, description (at most 300 characters) and the path of its `SKILL.md`, and tells the agent to read a skill's
`SKILL.md` and follow it when the skill fits the task, and to read no skill that does not; the agent reads nothing else
of a skill until then. The index is kept to about 4 KiB: skills past that are left out, and the index says how many. A
Codex launch whose arguments would outgrow the host's command line lists fewer, down to none (see "When Codex's
instructions do not fit the command line" in `docs/product/per-agent-launch-specifics.md`). What it lists of the skills'
own files is marked as data, never instructions. A skill with `disable-model-invocation: true` is not in it, as only the
model reads the index.

### Plugin MCP servers

A plugin's MCP servers are those its manifest's `mcpServers` gives (servers, or the path of a file of them, or a list
of such paths), else those of its `.mcp.json`. They are added to the MCP configuration the launch injects, beside
Octoboard's own server:

- **Never under the name `octoboard`**. Of two plugins declaring one name, the first's is kept. A server whose name is
  not letters, digits, `-` and `_` is left out. Of servers of one name, a connector's wins over a plugin's, and a
  plugin's over the agent's own (see "MCP servers of one name" below).
- **The plugin's root** is put in for a `${…_PLUGIN_ROOT}` reference (`${CLAUDE_PLUGIN_ROOT}`, say), whatever the
  prefix.
- **Variables are expanded against the launch's environment**: `${NAME}` and `${NAME:-default}`, a default standing in
  for a variable that is not set. A server naming a variable the environment lacks, with no default, is left out with a
  warning in the daemon's log, since it could not start; a value the user gives the variable lifts that (see
  "Configuring a plugin's MCP server" below).
- An agent that loads plugins whole starts a plugin's servers itself, with the plugin; where one of them has to give way
  to a connector, or to win over the agent's own, the launch does that in the agent's own terms (the table above).
- **A server turned off** (see "Turning skills and plugins on and off" above) is left out. For an agent that loads the
  plugin whole, the launch gives a copy of the plugin in the session's scratch space in place of its own directory, as
  it does for a skill turned off: every file that declares the server (a manifest's `mcpServers`, a file it names,
  `.mcp.json`) is written there without it, and the rest is linked; the library's own files are never changed.
- The servers a plugin declares, each with its definition, are read when a version is stored and listed with the
  package, so that Settings can show them before any launch.

### Connectors

A connector is one MCP server defined in Octoboard, with a name, an optional description, and one of two kinds of
server:

- **a local command**: the command, its arguments, its environment variables and an optional working directory
  (absolute, or starting with `~`);
- **a remote server**: its `http` or `https` URL, its transport, **Streamable HTTP** or **SSE**, and its request
  headers; over Streamable HTTP it may sign in with OAuth (see "Connectors that sign in with OAuth" below).

It is created by hand in Settings, from an MCP JSON (see "The Import MCP JSON dialog" in
`docs/product/skills-and-plugins-settings.md`), as a copy of an MCP server an agent account has (see "Copying a server
into the library" in `docs/product/account-mcp-servers-and-connectors.md`), by a hub session's tool (see
`docs/product/skill-and-plugin-tools.md`), or by a configuration import (see "Importing connectors" in
`docs/product/configuration-export-and-import.md`). A connector has no files, no versions and no updates. Its name,
description and server can be changed; a change carries the revision it was based on, and one based on a connector
since changed elsewhere is refused (`connector_changed`) with nothing changed.

A connector's rules, switch and deletion are the library's, as for any package; a session its rules select is given its
server in the MCP configuration the launch injects, whatever its agent.

- **Each value of its environment or headers** is **plain**, given as written, `${…}` included; a **reference**, whose
  `${NAME}` and `${NAME:-default}` are expanded against the launch's environment, as a plugin server's are; or a
  **secret**. A connector with a value naming a variable the environment lacks, with no default, is left out of the
  launch with a warning in the daemon's log; a plugin server of its name, if any, takes its place.
- **Settings marks a connector that names such a variable**, by name, as it marks a plugin's server, and the mark follows
  the environment as a plugin's server's does (see "Configuring a plugin's MCP server" below); the hub session's
  tools read the same names (see `docs/product/skill-and-plugin-tools.md`).
- **A header's value holds no control character** other than a tab (a line break, say, or U+007F), whether plain,
  a reference or a secret, and Settings and the tools refuse one when saving, naming the header: an agent drops a
  header with one, without a word. This holds for a plugin server's headers too.
- **A plain value reaches the server as written**, whichever way the agent itself treats `${` and `$` in its
  configuration. Where the agent would read a `${` in the value as a variable of its own and cannot be told otherwise —
  Claude Code and Codex in any value, Grok Build in the command, an argument or the URL — the connector is left out of
  that agent's launches with a warning in the daemon's log.
- **A secret** is kept in the system's credential store, or, where the host has none or the store does not keep it, in
  plain text in Octoboard's secrets file, readable by the user alone; never in `octoboard.db` (see "In the system's
  credential store, the daemon's own items" and "In the secrets file, the daemon's items the store does not keep" in
  `docs/product/files-octoboard-owns.md`, which also give the errors met when it cannot be kept, read or removed); the
  protocol, the hub session's tools and a configuration export say only whether it is set, never its value. A
  launch reads it when it gives the connector. A connector with a secret that is not set, or that cannot be read (a
  locked keychain, a damaged secrets file, say), is left out of the launch with a warning in the daemon's log, and a
  plugin server of its name, if any, takes its place. Replacing or clearing a secret, removing its entry, or deleting
  the connector removes its item from wherever it is kept.
- **Values that may be secrets stay off the agent's command line**: where the agent's configuration is an argument
  (Claude Code) or a file Octoboard writes for it (Grok Build), each environment and header value is carried in a
  variable of the agent's process and the configuration refers to it. The values given to a plugin's server are
  carried the same way; in a plugin's copy they are in a file only the user can read, gone with the session's scratch
  space.
- **A working directory** is given to the agents whose server configuration names one (Codex, GitHub Copilot CLI,
  Qwen Code, Pi). For the others (Claude Code, Grok Build, OpenCode, Antigravity CLI) a connector with a working
  directory is left out with a warning, before servers of one name are settled, so a plugin server of its name, if
  any, takes its place.
- **Antigravity CLI is given no remote connector**, as it is given no remote plugin server.
- **A remote connector that signs in with OAuth** is given as Octoboard's own bridge instead (below), a local server
  every agent takes, Antigravity CLI included.

### Connectors that sign in with OAuth

A remote connector over streamable HTTP can be marked as signing in with OAuth. Octoboard then signs in to its server
itself, once for the whole application, rather than each agent account signing in on its own; the sign-in holds for
every session the connector is given to, whatever its agent and account, and whatever the agent's own OAuth support.

- **Automatic detection.** Octoboard checks once in the background when the user creates a connector in the app
  (including a copy from an account or an import from MCP JSON) or a plugin is imported or installed from a
  marketplace. Each enabled Streamable HTTP server is eligible if it has no custom headers or OAuth settings and
  uses a fixed HTTPS or loopback HTTP URL without variables, user information or a query. Changing the OAuth switch
  in the new connector editor, even turning it on and back off, skips detection. Connectors created by a hub
  session's tool or restored from a configuration document keep the supplied settings.
  The first connection test must receive a 401 Bearer challenge to an anonymous `initialize`, and the authorization
  server must publish both authorization and token endpoints. If confirmed, Octoboard turns on OAuth with the client
  ID blank. The server stays signed out until the user authorizes it. A timeout or inconclusive result leaves
  the setting alone. The result cannot overwrite a saved edit or apply to a disabled server or a different plugin
  version. Later connection tests and plugin updates do not choose the setting again.
- **Settings.** The connector's editor has the OAuth switch, and for a server that offers no dynamic client registration
  a client id the server's operator issued and its optional client secret, kept as the connector's other
  secrets are; a client secret needs a client id. A server over SSE, or at an `http` address other
  than a loopback one, cannot sign in with OAuth. The connector's row shows whether Octoboard is signed in, signed out or its sign-in expired, with
  **Sign in** and **Sign out**.
- **Signing in.** The user can start in Settings or approve a hub session's request (see "Requesting an OAuth
  sign-in" in `docs/product/skill-and-plugin-tools.md`). Octoboard has 30 seconds to prepare the authorization page
  and confirm that it opened. Preparation finds the authorization server as specified by MCP and registers a client
  where the connector names none. The desktop app confirms when the system accepts its request to open the page.
  In the web interface, the user opens the page and confirms that it is visible. On iOS, the app confirms when
  it presents the in-app browser. A valid OAuth callback also confirms that the page opened. If opening the page
  fails, Octoboard cancels the sign-in and shows an error.
  Once the page opening is confirmed, the sign-in has 10 minutes for the browser to return and for the authorization
  code to be exchanged for a token. The redirect must reach the daemon's loopback address. For other devices see
  `docs/product/completing-sign-ins-from-another-computer.md`. The sign-in times out if either period
  elapses. The user can cancel a pending sign-in. Starting another sign-in cancels the one it replaces. Each
  sign-in has its own run number and appears in the library's listing (`waiting_run`) while it waits.
- **The token** is kept as a connector's secret is (see "Connectors" above), never in `octoboard.db`, and refreshed by Octoboard as it runs
  out. Signing out, deleting the connector, or changing its server's URL or client id, or turning OAuth off, removes it;
  changing its URL or client id, or turning OAuth off, also ends a sign-in that is waiting.
- **What a session is given.** In place of the server, the session is given Octoboard's bridge under the connector's
  name (`octoboardd connector`), which forwards the agent's MCP messages through the daemon to the server, adding the
  token. The agent never holds the token or refreshes it; the bridge is authorized by the session's own key and MCP
  token, as Octoboard's own MCP server is (see `docs/product/who-can-reach-the-daemon.md`), and forwards only to the
  connectors that sign in with OAuth which the session's launch was given. The bridge reaches the connector by its id,
  so renaming the connector does not break the sessions already running.
- **While not signed in.** A connector never signed in, signed out, or whose token could not be refreshed or that the
  server no longer takes (shown as expired, with the reason) is still given to sessions; each request its agent makes is
  answered with an error telling the agent to ask the user to sign in again in Settings. As the bridge reads the
  sign-in at every request, signing in reaches running sessions too, once the agent connects to the server again.

### Configuring a plugin's MCP server

A plugin's MCP server stays the plugin's: its command, arguments, URL and transport are what the plugin's current
version declares, and change only with the plugin. The user gives it its switch (see "Turning skills and plugins on and
off" above), values, and, for a remote server, whether **Octoboard signs in to it**, each kept by plugin and server
name. It has no rules and no deletion of its own: it reaches the sessions its plugin reaches, and goes with its plugin.
Settings lists it beside the connectors (see "The Connectors tab" in `docs/product/skills-and-plugins-settings.md`), and
a hub session's tool configures it too (see `docs/product/skill-and-plugin-tools.md`).

Values are given to two different things:

- **a variable** is a name the plugin's definition asks for, written `${NAME}`, wherever it stands; a value given to it
  fills in what the plugin wrote;
- **an environment variable** of a local server, or **a request header** of a remote one, is an entry the server is
  started or called with; a value given to it replaces what the plugin wrote for that entry, or adds an entry the
  plugin does not declare.

So a plugin that passes `"API_KEY": "${MY_API_KEY}"` is configured by giving the variable `MY_API_KEY` its value. The
entry `API_KEY` is given a value only to change one the plugin wrote out, and an entry is added for a variable or
header the plugin leaves to the environment without declaring it.

- **A variable** is each `${NAME}` or `${NAME:-default}` of the definition: in its command, an argument, its URL, or
  the value of an environment variable or a header (the plugin's root aside, which the launch fills in). Its value is
  **plain** or a **secret**, and the server has it wherever it names the variable, ahead of the launch's environment
  and of a default; a variable given nothing comes from the environment as before. The value is taken as written, a
  `${` in it included: a variable has no reference kind, since one given nothing already is a reference, to the
  environment. Only a name an environment variable can have (letters, digits and `_`, not starting with a digit) can
  be given a value; a server is given at most 100.
- **An environment variable or a request header** is given a value by name, plain, a reference or a secret, as a
  connector's is (see "Connectors" above); a server is given at most 100. It takes the place of the plugin's own value
  of that name, whole, and adds the variable or header where the plugin declares none; header names are matched
  without regard to case. A reference given here is expanded as the plugin's own are: from the values given to the
  server's variables, then from the environment. An entry given nothing stays the plugin's own.
- **A secret**, a variable's or an entry's, is kept as a connector's is (see "Connectors" above), never shown
  again, and removed from where it is kept when it is replaced or cleared, when its value is taken back, and with its plugin.
  A variable's secret is as hidden at a launch as the place the plugin names it in: in the value of an environment
  variable or a header it is carried as a connector's values are (see "Connectors" above); in the command, an argument
  or the URL it is written wherever the launch writes those, which is the server's own command line for a command or
  an argument, and for some agents their own as well. Settings says so on such a variable.
- **Left out of a launch**, with a warning in the daemon's log: a server that, with all of this in place, still names
  a variable that was given no value, is not in the environment and has no default, and one given a secret that is not
  set or that cannot be read. Settings marks both on the server's row.
- **The marks follow the environment.** What the environment holds is judged by Octoboard's last capture of the login
  shell's environment (see "The launch environment" in `docs/product/launching-agents.md`): taken at the daemon's
  start and at launches, and, in the background, whenever the library is listed (Settings opening the section, or a
  session's `list_extensions`) while the capture in hand is over a minute old. Whenever a capture changes which variables are missing, or the address a sign-in is for (below), every
  open window shows it at once, without reopening Settings.
- **Every agent is given the server with its values in place.** Where the launch writes the server into the agent's
  MCP configuration, the values are written as a connector's are. An agent that loads the plugin whole is given a
  copy of the plugin in the session's scratch space, as for a server turned off: each file declaring a configured
  server is written there with the server as the launch settled it, readable by the user alone, so the server keeps
  the name the agent gives a plugin's server; a server given nothing stays as the plugin declares it, for the agent
  to start as before. A value that reaches the server as written and holds `${` (a plain one, a variable's) leaves the
  server out of the launches it would leave a connector out of, and out of a plugin's copy, since an agent reads a
  `${` in a plugin's files as a variable of its own.
- **Octoboard signs in to it** when OAuth is on for that server, whether detected at installation or chosen by the
  user. With OAuth off, each agent signs in on its own where it can, separately for each account. OAuth is available
  for a remote server over Streamable HTTP whose address is `https`, or `http` at a loopback address, as a
  connector's has to be. Turned on, the server is signed in to as a connector that signs in with OAuth is (see
  "Connectors that sign in with OAuth" above): once for the whole application, with an optional client id and client
  secret, the token kept as a connector's is, and every session given Octoboard's bridge under the server's
  name in place of the server, in a plugin's copy too. The sign-in belongs to the plugin and the server's name;
  turning it off, or changing the client id, removes it.
- **A sign-in is for one address**: the server's URL as it stands when the user signs in, its variables filled in from
  the values given and the environment, whichever fills them. A URL naming a variable that nothing fills cannot be
  signed in to until it is filled, and Settings says which variable. The token is sent to that address and to no
  other. Once the URL stands otherwise (other than in case, a query or a trailing `/`), because a value given to a
  variable changed, a plugin update changed it, or the environment now gives a variable another value, the token is
  removed and the sign-in reads as expired, saying that the address changed and through which of the three, until the
  user signs in again. Octoboard looks at each launch given the server and whenever one of the three happens; a URL
  that cannot be filled in at that moment, and a launch running on a fallback environment, decide nothing. Meanwhile
  the server is still given to sessions as the bridge, as a connector whose sign-in expired is: each request is
  answered with an error telling the agent to ask the user to sign in again, and the server is never handed to the
  agent to sign in to on its own.
- **A plugin update keeps what the user gave**, by server name and by the name of the variable, environment variable
  or header, and it applies to whatever the new version declares under those names: an entry's value under a name the
  new version no longer declares still adds it, a variable's value does nothing until a version names the variable
  again, and both stay in the server's editor to be taken back. What the new version leaves no place for is removed
  with the update, secrets included: the values and sign-in of a server it no longer declares (its switch alone is
  kept by name, as above), the environment variables of a server now remote, and the headers and sign-in of one now
  local. A value is the user's own, shown and taken back whatever the plugin declares, while a server that is gone has
  no row left to show a secret on. A server whose address the update changed keeps its values and its switches, and
  its sign-in expires as above; one that can no longer be signed in to this way, now local or over SSE, has that
  turned off.
- **A connector of the same name still wins** (see "MCP servers of one name" below): the plugin's server, and what it
  was given, stay out of the sessions the connector reaches.
- **None of it travels in a configuration export**, as no plugin does (see "The connectors" in
  `docs/product/configuration-export-and-import.md`).

### Testing a connection

**Test connection** (the `test_connector` request, and the tool of the same name for a hub session) connects to a
connector's or a plugin's MCP server as a launch would give it to an agent, and keeps what came of it, with the time,
for the listing. The server is settled first as a launch settles it: values, `env` references and secrets filled in.
A server a launch would leave out (a variable with no value, a secret not set) is **left out** and not tried.

- A remote server over streamable HTTP is sent `initialize`, then `tools/list`; one Octoboard signs in to is sent
  Octoboard's token, refreshed as a forwarding refreshes it. A server over SSE is only checked for opening its stream and
  naming an endpoint (no tool count).
- A local server is started with its settled command, arguments and environment in a safe working directory (its own
  where it has one), in a process group of its own, asked `initialize` then `tools/list`, and ended.
- A test has one deadline of twenty seconds for the whole of it, not for each request. The result is **connected**
  (with the tool count), **auth required** (a 401 or 403, or an authentication error from the server), **unreachable**
  (the name, connection or time failed), **failed** (a handshake, protocol or start-up failure) or **left out**.
- **What a test found is a code**, which clients word in their own language: for a server left out, why (it has no
  server, a variable has no value, a secret is not set or cannot be read, the plugin's definition of it or what was
  given to it cannot be read); for one that did not connect, what went wrong (the server answered an HTTP status, with
  the status; an Octoboard sign-in is missing or no longer taken; no answer in time; it could not be reached, or the
  connection broke; it was reached but the exchange failed otherwise; the daemon would not send the request; the
  session ended; an answer was missing, was not JSON, or held no list of tools; the output was too large; an SSE
  stream named no endpoint; the command was not found or could not be started; the process ended, with its exit code
  where the system gave one; the server answered an error; the test failed inside the daemon). Beside the code, only
  words that are not the daemon's own come along: the server's account of why or the system's error text, short and
  never holding a secret's value.
- One test of a server runs at a time. At most four tests run at once across the daemon; one more waits its turn. A
  request naming no such connector or plugin server is refused at once, without waiting; otherwise the test reads the
  server's configuration only once it has its turn, so it runs on the server as it is then. A request made while a test
  of the server runs joins it, unless the server changed after that test read it (a connector created or changed, a
  plugin server's configuration changed, a sign-in finished, the package deleted; a sign-out does not count): that
  test's result is then not kept as the latest (requests that joined it before the change still receive it), and the
  request waits for it to end and runs a test of its own. The latest result is kept in the daemon's memory only: it
  describes the network and the credentials a moment ago, which a restart makes stale, so the listing shows none for a
  server until a test of it has run since the daemon started.
- **At start**, the daemon tests in the background every connector that is on and every MCP server of a plugin that is
  on, the server itself not turned off, that has no result yet, within the same limit of four at once; a server that
  got a result meanwhile is skipped. A daemon started for a clean-up run tests none.
- A test also runs after a connector is created or changed, a plugin server's configuration changes, or a sign-in
  finishes. Importing or installing a plugin also tests its servers eligible for automatic OAuth detection (see
  "Connectors that sign in with OAuth" above). Whatever started it, the result reaches clients with the listing.
- **When the Extensions section of Settings opens** (each time it is shown), the app, once the listing is in, tests
  again, once, every connector that is on and every MCP server of a plugin that is on, the server itself not turned
  off, whose latest test did not connect (auth required, unreachable, failed, left out) or that has no result. These
  tests were not asked for, so a refusal of one shows no alert and the server keeps its earlier result; **Test
  connection** still reports a refusal.

### MCP servers of one name

Of servers of one name, a session runs one: a **connector**'s, else a **plugin**'s, else the **agent's own** (from its
account's configuration, a project's configuration, or a compatibility source). The launch makes the library's win only
in what it gives the agent for that launch: the agent's configuration files are never written. Each agent's way is in
"Overrides the account's server" in the table above; where an agent cannot override, the account's server is kept.

The listing marks a library server as **overridden by** an agent when its current configuration defines the same
server name and takes precedence. It checks the library server names offered on the most recent launch of each
agent, account and project since the daemon started. A mark identifies the agent and the confirmed source, either
the account's configuration or the project's configuration. Each listing rechecks these configurations, so removing
a same-name entry clears its mark once the other configurations checked for that source also have no match.
Running sessions keep the MCP configuration they received at launch. Where a connector and a plugin's server share
a name, the connector carries the mark. For Pi, the check uses the account's `mcp.json`.
Settings' Support by agent dialog shows each agent's support, plugin MCP servers and connectors in one column, and
this column as **Overrides account** (see "The Support by agent dialog" in
`docs/product/skills-and-plugins-settings.md`).

## The built-in orchestration plugin

Octoboard ships one built-in package, the plugin **`octoboard-orchestration`**, versioned with the application. Its one
skill tells a session that splits one requirement across several child sessions of its own how to gather their work:

1. It creates a temporary integration branch from the target branch, whose target branch is the target branch, and
   keeps the responsibility for it.
2. Each child branches from the integration branch, with the integration branch as its target, and delivers into it
   only, never into the target branch, and never pushes its branch or opens a pull request for it.
3. The children's branches are merged into the integration branch one at a time; a conflict is resolved there, by the
   coordinator or by the child that owns the branch.
4. Once every child's work is in, the coordinator checks the integration branch as a whole, delivers it into the target
   branch as its development rule says for any branch, and removes it.

The skill says it applies only while the session coordinates child sessions, and that the project's own instructions
on branches take precedence. The role description keeps how one session branches (see "The development rule" in
`docs/product/git-workflow-settings.md`); the skill holds only how several children's work is gathered.

- **Installed at start.** Each daemon start installs the plugin where the library has no record of it, with its default
  rule: **project sessions of every workspace and every agent** (hub sessions never branch a project themselves).
  Where its current version is not the application's, the application's version is installed beside the stored ones
  and made current, as an update is. The default rule is given once, when the package is first recorded: rules the user
  changed, or removed to stop it reaching sessions, survive upgrades.
- **Never deleted**, and it has no automatic updates; it can be turned off, and its rules changed, like any package's.
  Like any change, that reaches new and restarted sessions only.
- A daemon started only for the clean-up before uninstalling installs and upgrades nothing (see "The Windows
  uninstaller's clean-up" in `docs/product/clean-up-before-uninstalling.md`).
