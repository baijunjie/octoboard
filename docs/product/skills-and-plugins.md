# Skills and plugins

Octoboard keeps a library of skills and plugins of its own and hands each to the sessions its rules pick, whatever
their agent or account. A **skill** is a directory holding a `SKILL.md`; a **plugin** is a directory with a plugin
manifest, which may hold skills (each a directory below its `skills/` with a `SKILL.md`), MCP servers, and, for the
agents that load a plugin whole, hooks, agents and commands. Each skill or plugin in the library is a **package**: a
standalone skill is a package of its own, and a plugin is one package with every skill it holds.

Nothing of the library is written into a project or into an agent account's configuration directory: every package
is given to a session per launch, the way the rest of Octoboard's additions are (see "What is injected on every
launch" in `docs/product/launching-agents.md`), so one installed package reaches every account and every agent its
rules allow. Octoboard fetches and installs packages itself; it never runs an agent's own plugin or marketplace
command. The library lives under `~/.octoboard/extensions/` (see `docs/product/files-octoboard-owns.md`).

The user manages the library in Settings' **Skills and plugins** section (see
`docs/product/skills-and-plugins-settings.md`); a console session can too, through its tools and with the user's
approval (see `docs/product/skill-and-plugin-tools.md`). Marketplaces, versions and updates are in
`docs/product/plugin-marketplaces-and-updates.md`.

## Where a package comes from

Each package has an **origin**:

- **Built in**: shipped with Octoboard and versioned with the application (see "The built-in orchestration plugin"
  below).
- **Imported**: from a folder or a zip archive on the daemon's host (see "Importing a skill or plugin" below).
- **From a marketplace**: installed from a plugin marketplace the user added (see
  `docs/product/plugin-marketplaces-and-updates.md`). It keeps the name of its marketplace after that marketplace is
  removed.

A package has a name, an optional description, the skills its current version holds (for a plugin, each skill's name,
directory and description, as its `SKILL.md` states them, the name else its directory's; for a standalone skill, its
one skill, named as its `SKILL.md` states, else after the package), and its version, where one is stated (see
"Versions" in `docs/product/plugin-marketplaces-and-updates.md`). A package's files are never edited once stored: no
operation writes into them, and they can only be read.

Names are unique per origin, compared without regard to case: two imported packages cannot share a name, nor can two
packages of one marketplace, while two marketplaces may each offer a plugin of one name. A name, and a version, is 1 to
64 ASCII letters, digits, `.`, `_` and `-` (a version also `+`), starting with a letter or digit; a name is also not one
Windows reserves for a device.

## Importing a skill or plugin

An import takes the path of a folder or a zip archive on the daemon's host, absolute or starting with `~`:

- **What it is.** A `plugin.json` at the package's top, in `.claude-plugin/` or in `.codex-plugin/` makes a plugin; else
  a `SKILL.md` at its top makes a standalone skill. Where the folder or archive has neither but holds a single folder
  at its top, that folder is the package. Anything else is refused as neither a skill nor a plugin.
- **Its name** is the manifest's `name` (a skill's, from its `SKILL.md` front matter), else the folder's or archive's
  name; **its version** is the manifest's `version`, else none.
- **A name already taken** by an imported package is refused; nothing is overwritten. The other package has to be
  deleted first.
- **Refused as unsafe**: an archive entry that would land outside the package (an absolute path, a `..`, a name with a
  backslash or starting with a drive such as `C:`, a link leading out), or anything but a file, a directory or a link
  to a file inside the package.
- **Size limits**: at most 64 MiB and 10,000 files and directories, unpacked.
- A file that is no readable zip archive, a manifest that cannot be read, or a name or version that breaks the rules
  above is refused too. A refused import leaves nothing behind.

An imported package keeps the version it was imported with: it has no updates.

## Deleting a skill or plugin

Deleting a package removes it whole: its record, its rules and every stored version, at once, the versions running
sessions were given included. Sessions launched afterwards are no longer given it. A built-in package cannot be deleted;
turning it off stops it reaching sessions instead (see "Turning skills and plugins on and off" below).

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

Like every change to the library, this reaches only sessions launched afterwards (see "When a change reaches
sessions" below).

## Assignment rules

A package reaches the sessions its **rules** match. Each rule matches sessions on three counts:

- **Console**: every console, or one console. A package whose only rules name one console is invisible to the others.
- **Sessions**: console sessions, project sessions, or both.
- **Agents**: every agent, or a chosen set of agents.

A session is given a package when **any** of its rules matches it. A package with no rule reaches no session. A package
has at most **32** rules.

**The default rule.** A package that is imported or installed from a marketplace is given one rule matching console
and project sessions of every console and every agent, so it reaches every session until its rules are changed. A
console session's tool call that installs or imports may give rules of its own instead, in the same approval (see
`docs/product/skill-and-plugin-tools.md`). An update keeps the package's rules. A built-in package has default rules of
its own (see "The built-in orchestration plugin" below).

**Rules are replaced whole, and never over a change not seen.** A package's rules carry a revision that moves on at
each change. A save that was based on rules since changed elsewhere is refused, and nothing is changed: the rules
dialog keeps the user's edits and offers to reload the current rules (see "The Rules dialog" in
`docs/product/skills-and-plugins-settings.md`).

**Deleting a console removes the rules that name it**, and moves the revision of each package that had one on, as a
change of its rules does. A package whose every rule named that console is then left with none, reaching no session.
A rule naming a console that is gone (one held in an open rules dialog) is shown as a deleted console.

## When a change reaches sessions

Every launch of a session — a new one, a resume, a restart for an account switch or a model change — resolves the
packages its rules match afresh and gives the session the current version of each. A running session keeps what its
launch was given: a change to the library (an import, an install, an update, a deletion, turning something on or off,
new rules) reaches **new and restarted sessions only**. A session launched with an earlier version keeps that version's
files until it is archived (see "Versions" in `docs/product/plugin-marketplaces-and-updates.md`); a deletion is the
exception, which removes them at once.

## What each agent is given

What a session's agent takes of its packages, and how, is declared by its provider for three kinds of content:

- **Skills**, a standalone skill's or a plugin's.
- **Plugin MCP servers**, the MCP servers a plugin declares.
- **Whole plugins**: a plugin as a whole, its hooks, agents and commands included.

Each is **native** (the agent takes it through a per-launch way in of its own), **fallback** (Octoboard's fallback, for
skills the skill index below), or **not supported** (the agent's sessions go without it). A plugin's hooks, agents and
commands have no fallback.

### Support by agent

| Agent | Skills | Plugin MCP servers | Whole plugins | How the launch gives them |
|---|---|---|---|---|
| Claude Code | Native | Native | Native | The library's skills as one plugin, `octoboard-skills`, and each plugin whole, each with `--plugin-dir`; a plugin's servers come with it |
| GitHub Copilot CLI | Native | Native | Native | As Claude Code; each plugin is given with Claude Code's manifest, which Copilot reads |
| Grok Build | Native | Native | Native | Skills in `[skills] paths` of the session's copy of `config.toml`; each plugin as a link in the per-session Grok home's `plugins/`, enabled by the name its manifest states (else its package's) in that copy, which is not written back (see "The per-session Grok home" in `docs/product/per-agent-launch-specifics.md`); of two plugins of one name, from two marketplaces, only the first is given |
| Qwen Code | Native | Native | Not supported | Skills in `skills.directories` of the launch's system settings; plugin servers in the launch's MCP configuration |
| Pi | Native | Native | Not supported | Each skill with `--skill`; plugin servers in the launch's MCP configuration |
| OpenCode | Native | Native | Not supported | Octoboard's plugin adds the skills to `skills.paths` of the configuration OpenCode merged, beside the user's own; OpenCode 2 sessions get the skill index instead. Plugin servers in the launch's MCP configuration |
| Antigravity CLI | Native | Native | Not supported | Skills in `config/skills` of the launch's own directory (below); plugin servers in the launch's MCP configuration, stdio servers only |
| Codex | Fallback | Native | Not supported | The skill index; plugin servers as `-c mcp_servers.…` overrides, translated as Claude Code's servers are for Claude compatibility (see "Claude compatibility for Codex" in `docs/product/compatibility-between-agents.md`) |

Where an agent loads plugins whole, a plugin's skills and servers come with the plugin and are given nowhere else, so
nothing is given twice. Such an agent is given a plugin that has skills turned off as a copy of it, made of links to the
plugin's entries without those skills, in the session's scratch directory; the library's files are untouched and the
copy goes with the scratch directory. The skill picker lists the library's skills for an agent that names its skills in
messages and takes them natively (see "Claude Code's skills and commands" in `docs/product/session-skills.md`); Codex,
which takes them through the skill index, lists none of them.

**Antigravity CLI's skills directory.** A launch given skills of the library makes `config/skills` of its private
directory its own: a link to each of the user's own skills and to each of the library's, the user's keeping a name both
have. A skill the agent creates in `config/skills` during such a session therefore lands in the launch's directory, not
the user's, and is gone when the next launch builds the directory afresh. A launch given none links the user's own
`config/skills` as it is.

### The skill index

A session whose agent takes skills through the fallback has the **skill index** in its role description, a console
session's included (see "What is injected on every launch" in `docs/product/launching-agents.md`). It lists each skill
by name, description (at most 300 characters) and the path of its `SKILL.md`, and tells the agent to read a skill's
`SKILL.md` and follow it when the skill fits the task, and to read no skill that does not; the agent reads nothing else
of a skill until then. The index is kept to about 4 KiB: skills past that are left out, and the index says how many.
What it lists of the skills' own files is marked as data, never instructions.

### Plugin MCP servers

A plugin's MCP servers are those its manifest's `mcpServers` gives (servers, or the path of a file of them, or a list
of such paths), else those of its `.mcp.json`. They are added to the MCP configuration the launch injects, beside
Octoboard's own server:

- **Never under the name `octoboard`**, and never in place of a server the agent's own configuration defines under the
  same name, which stays as it is. Of two plugins declaring one name, the first's is kept. A server whose name is not
  letters, digits, `-` and `_` is left out.
- **The plugin's root** is put in for a `${…_PLUGIN_ROOT}` reference (`${CLAUDE_PLUGIN_ROOT}`, say), whatever the
  prefix.
- **Variables are expanded against the launch's environment** where Octoboard writes the server into a configuration
  of the session's own (Qwen Code, Pi, OpenCode, Antigravity CLI): `${NAME}` and `${NAME:-default}`, a default standing
  in for a variable that is not set. A server naming a variable the environment lacks, with no default, is left out,
  since it could not start. Codex's servers are settled as its Claude compatibility settles Claude Code's.
- An agent that loads plugins whole starts a plugin's servers itself, with the plugin.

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
  rule: **project sessions of every console and every agent** (console sessions never branch a project themselves).
  Where its current version is not the application's, the application's version is installed beside the stored ones
  and made current, as an update is. The default rule is given once, when the package is first recorded: rules the user
  changed, or removed to stop it reaching sessions, survive upgrades.
- **Never deleted**, and it has no automatic updates; it can be turned off, and its rules changed, like any package's.
  Like any change, that reaches new and restarted sessions only.
- A daemon started only for the clean-up before uninstalling installs and upgrades nothing (see "The Windows
  uninstaller's clean-up" in `docs/product/clean-up-before-uninstalling.md`).
