# A session's skills

What the daemon lists as the skills a session's agent offers, which the message composer's skill picker shows (see
"Picking one of the agent's skills" in `docs/product/composer-mentions-and-skills.md`). A client asks for them with
`list_session_skills`.

## Which agents have skills

Each provider declares in its descriptor's capabilities how a message names one of its agent's skills
(`skill_mention`): the prefix written before the skill's name, and whether the prefix names a skill anywhere at the
start of the message or after whitespace (`anywhere: true`) or only at the start (`anywhere: false`).

| Agent | Prefix | Anywhere |
|---|---|---|
| Claude Code | `/` | no |
| Codex | `$` | yes |

Every other agent declares none (`skill_mention` is null): a request for one of its sessions is answered with an empty
list, which is no error.

## The request

`list_session_skills` takes the session and is answered with `session_skills_listed` (`id`, `session`, `skills`). Each
entry of `skills` is `{name, description?}`: `name` is what follows the prefix (`review`, `plugin:skill`,
`dir:command`), and `description` is the `description` of the skill's or command's own front matter, left out where it
gives none, but for a Claude Code command, which then has the first line of its text, as in Claude Code. The list is
sorted by name and holds each name once, the first found of a name winning (the order of each agent below).

The skills are read from the disk afresh on every request, as the session's launch would find them: from the session's
own working directory, from its account's configuration directory, with the compatibility sources its launch settings
turn on, and with the skills and plugins of Octoboard's library its rules would give a launch now, as its agent takes
them natively (see `docs/product/skills-and-plugins.md`). For a Codex session, what comes from the library and from
Claude compatibility is instead what its running launch gave it (see "Codex's skills" below). The request is refused
with `unknown_session` for a session the daemon does not know, and with `session_skills_timed_out` when the scan does
not finish in time (see "Limits" below). An account directory that the agent's variable cannot name is refused as the
session's launch refuses it, never answered with the default account's skills.

**Only skills and Claude Code's custom commands are listed**, in a Codex session the commands given to it as skills:
never an agent's built-in commands, and never Codex's custom prompts in a Codex session.

## Claude Code's skills and commands

Found in this order, which decides a name clash (the user level wins over the project, as Claude Code decides it). A
skill also wins over a command of its name, wherever either lies, but in a plugin holding both the command wins:

1. **The user level**: the skills and commands of the account's configuration directory.
2. **The project level**: those of the `.claude` directory of the working directory and of each directory above it up
   to the repository root (the nearest directory holding `.git`), nearest first; outside a repository, up to but not
   including the home directory. The climb never takes in the home directory itself.
3. **Enabled plugins**: the skills and commands of each enabled plugin, named `<plugin>:<name>`. A plugin is enabled by
   the first of these files whose `enabledPlugins` names it, `true` enabling it: the working directory's
   `.claude/settings.local.json`, the repository root's `.claude/settings.local.json`, the working directory's
   `.claude/settings.json`, the user's `settings.json`. Its directory is the `installPath` of its entry in the
   configuration directory's `plugins/installed_plugins.json`, an entry made for this project taken before a user-level
   one, whatever project an entry names; `<plugin>` is the plugin's key before its `@`.
4. **Octoboard's library**: its skills, which the launch gives as the plugin `octoboard-skills`, named
   `octoboard-skills:<name>` by the skill's name; and the skills and commands of its plugins, named `<plugin>:<name>`
   with `<plugin>` the name the plugin's manifest states, its skills turned off left out (see "What each agent is given"
   in `docs/product/skills-and-plugins.md`).
5. **Codex's skills and custom prompts**, while the session's Codex compatibility is on: those the launch gives as the
   plugin `codex-compat` (see "Codex compatibility for Claude Code" in `docs/product/compatibility-between-agents.md`),
   named `codex-compat:<name>`.

Within each of these places:

- **A skill** is a directory of `skills` holding a `SKILL.md`, named by its directory; the `name` of its front matter
  does not change it. One whose front matter says `user-invocable: false` is left out.
- **A command** is a Markdown file under `commands`, named by its path below `commands` without `.md`, with `:` between
  directories: `commands/frontend/component.md` is `frontend:component`, and a plugin's `commands/dir/c.md` is
  `<plugin>:dir:c`. A directory below `commands` that holds a `SKILL.md` is one command, named by its directory, and its
  other files are none. A plugin's manifest may name other files and directories in `commands`, which then take the
  place of its `commands` directory. One whose front matter says `user-invocable: false`, or that `skillOverrides` in
  the settings turns `off` (a plugin's excepted), is left out. A linked directory is followed, but not one of a
  project's that leads out of the repository, whose commands are not listed although Claude Code has them.

## Codex's skills

The directories holding a `SKILL.md` directly under these roots, nearest first: the `.codex/skills` and
`.agents/skills` of the working directory and of each directory above it up to the repository root, whether or not
Codex trusts the project, as Codex itself loads them; then the `skills` of the Codex home of the session's account; then
`~/.agents/skills`. Directories whose names start with a dot are skipped.

- **A skill is named** by the `name` of its `SKILL.md` front matter, else by its directory; a name is listed once, at
  its nearest place.
- **A skill the Codex home's `config.toml` turns off** (a `[[skills.config]]` entry with `enabled = false` naming its
  `SKILL.md`) is left out, and a farther skill of the same name is listed in its place. While that file cannot be read,
  no skill is listed. The `[[skills.config]]` entries of a project's own `config.toml` are not read.
- **Skills and commands the session's running launch gave Codex**, those of Octoboard's library and, with Claude
  compatibility on, of the user's Claude Code configuration, are listed under the names Codex accepted, including
  the plugin prefix in names such as `kit:review`. A skill left out adds no entry. None of these additions appear
  while the session has no process or its launch gave them as instructions only (see "Codex's skills" and
  "Codex's commands" in `docs/product/skills-and-plugins.md`).
- **Codex 0.166 differs** in finding a `SKILL.md` at any depth under a root and in listing two skills of one name both.

## Limits

- A skill's or command's file is read for its front matter only up to its first 256 KiB; a larger file is listed with
  no description. At most 5,000 entries of one directory are looked at.
- The walk of one Claude Code listing is capped at 20,000 entries and 3 seconds; one that reaches either answers what it
  found so far.
- A scan that does not finish within about five seconds — a directory it reads (the working directory, the account's, a
  plugin's) does not answer — refuses the request with `session_skills_timed_out`, and so does a request made while an
  earlier scan for the session is still stuck. Nothing is listed then; the next request scans again.
