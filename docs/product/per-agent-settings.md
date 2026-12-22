# Per-agent settings

Settings that apply to every account of one agent, the default account included, rather than to a single account: the
agent’s tags and its declared permission, compatibility and shell-command settings. Each is set in a
row of the agent's **Agent settings** dialog, opened from the Settings entry of the agent's menu in Settings' **Agent
accounts** section (see "The agent settings dialog" in `docs/product/agent-accounts.md`).

## Agent tags

The user can put tags on each supported agent: short free-form labels saying what the agent
is good for, such as "review" or "ui". They are **one list per agent**, applied to every account of that agent, the
default account included, not to an account or a model. They are information for agents; Octoboard itself selects
nothing by them. A tag follows the rules of a project's tag (see "Project tags" in `docs/product/project-tags.md`):
there is no list of tags to manage, a tag is typed the first time it is used, and each tag is trimmed, an empty one is
dropped and one matching another of the agent's tags ignoring case is dropped, the first spelling staying.

They are set in the **Tags** row, the first row of every agent's settings dialog, above the rows of the agent's
provider settings (see "Provider settings" below). A "?" help tip beside the row's name explains that tags
describe the tasks the agent is suited for and give other sessions a reference when choosing an agent. Under the
row's name, across the row's full width, is the same Tags field as a project's
(see "Editing a project" in `docs/product/projects.md`), its picked tags looking and behaving as there (see "Picked
tags" in `docs/product/project-tags.md`). The field has no visible label of its own; its accessible name is "Tags for"
and the agent. Its empty text input says the agent has no tags while none is picked, and invites adding a tag once one
is. The tags offered are the distinct tags the added agents carry (every agent's while the list of added agents is
undecided; see "Added agents" in `docs/product/agent-accounts.md`), tags differing only in case counting as one, so a
tag used on one agent is offered for the others; a typed tag matching an offered one takes its spelling.

Each change is saved as it is made, as the agent's whole list; the field stays usable meanwhile. One save is out at a
time: a change made while one is unanswered waits, and the save sent after it carries every change since. While saves
are outstanding the field shows the list last asked for, so changes made in quick succession build on one another and
never conflict with one another. Once the saves are answered it shows the stored tags, and a list another window set
meanwhile is shown then and built on by the next change. Each save is checked against the tags' version (see
`docs/product/concurrent-edits.md`): a save refused because another window changed the agent's tags just before it,
and a waiting change that would overwrite a list another window set meanwhile, are dropped, the field shows the stored
tags, and an error alert titled "Could not save the tags" says that a change was made elsewhere and nothing was saved.
Any other failed save is shown in the same alert with its own reason; a change that waited is still sent, unless a list
another window set is stored by then, when it is dropped too; and once no later change is still being saved the field
goes back to the stored tags.

The tags are kept by the daemon with the other application settings, so every window shows the same ones, and a change
reaches them at once; they survive a restart. **Removing an agent keeps its tags**, which come back when it is added
again (see "Reordering and removing an agent" in `docs/product/agent-accounts.md`); a removed agent's tags are not
offered for the other agents. Every session reads the tags of the agents a session could be opened on, with their
accounts, through `list_agents`, which does not list a removed agent (see
`docs/product/listing-agents-from-a-session.md`). Like the compatibility switches, a console session may read them but not
change them (see "Application settings: `get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md`), and a
configuration export that includes the accounts carries them (see "The agent account settings an export carries" in
`docs/product/settings-in-a-configuration.md`).

## Provider settings

Each agent's provider declares the settings the user can make for it. Each is **one setting per agent**, applied to
every account of that agent, the default account included. The compatibility switches among them can besides be held,
for the sessions they cover, by a console, a project or a session, whose value wins over the agent's (see
`docs/product/compatibility-switches-in-launch-settings.md`). Today they are:

| Agent | Row | Setting id | Kind | Carried by a configuration export | Readable by sessions |
|---|---|---|---|---|---|
| Claude Code | **Permission approval** (see "Approval modes" below) | `approval_mode` | Choice of `auto`, `manual`, `accept_edits`, `plan` or `bypass` | Yes | No |
| Claude Code | **Codex compatibility** (see "Codex compatibility" below) | `codex_compatibility` | Switch, off until chosen | Yes | Yes |
| Claude Code | **Codex compatibility** > **Edit**, **Luna** (see "Models for Codex agents" below) | `agent_model_luna` | Choice of `haiku`, `sonnet`, `opus`, `fable` or `parent`, `haiku` until chosen | Yes | No |
| Claude Code | The same dialog, **Terra** | `agent_model_terra` | The same choice, `sonnet` until chosen | Yes | No |
| Claude Code | The same dialog, **Sol** | `agent_model_sol` | The same choice, `sonnet` until chosen | Yes | No |
| Claude Code | The same dialog, **Astra** | `agent_model_astra` | The same choice, `opus` until chosen | Yes | No |
| Claude Code | **Simple shell commands** (see "Simple shell commands" below) | `simple_shell_commands` | Switch, off until chosen | Yes | Yes |
| Codex | **Permission approval** (see "Approval modes" below) | `approval_reviewer` | Choice of `user`, `auto_review` or `full_access` | Yes | No |
| Codex | **Claude compatibility** (see "Claude compatibility" below) | `claude_compatibility` | Switch, off until chosen | Yes | Yes |
| Codex | **Claude compatibility** > **Edit**, **Haiku** (see "Models for Claude agents" below) | `agent_model_haiku` | Choice of `luna`, `terra`, `sol`, `astra` or `parent`, `luna` until chosen | Yes | No |
| Codex | The same dialog, **Sonnet** | `agent_model_sonnet` | The same choice, `sol` until chosen | Yes | No |
| Codex | The same dialog, **Opus** | `agent_model_opus` | The same choice, `astra` until chosen | Yes | No |
| Codex | The same dialog, **Fable** | `agent_model_fable` | The same choice, `astra` until chosen | Yes | No |
| Grok Build | **Permission approval** (see "Approval modes" below) | `approval_mode` | Choice of `ask`, `auto` or `always_approve` | Yes | No |
| Grok Build | **Claude compatibility** (see "Claude compatibility" below) | `claude_compatibility` | Switch, off until chosen | Yes | Yes |
| Grok Build | **Claude compatibility** > **Edit**, **Haiku** (see "Models for agents in Grok Build" below) | `agent_model_haiku` | Choice of `newest`, `fast` or `parent`, `parent` until chosen | Yes | No |
| Grok Build | The same dialog, **Sonnet**, **Opus** and **Fable** | `agent_model_sonnet`, `agent_model_opus`, `agent_model_fable` | The same choice, `parent` until chosen | Yes | No |
| Grok Build | **Codex compatibility** (see "Codex compatibility" below) | `codex_compatibility` | Switch, off until chosen | Yes | Yes |
| Grok Build | **Codex compatibility** > **Edit**, **Luna**, **Terra**, **Sol** and **Astra** (see "Models for agents in Grok Build" below) | `agent_model_luna`, `agent_model_terra`, `agent_model_sol`, `agent_model_astra` | The same choice, `parent` until chosen | Yes | No |
| Antigravity CLI | **Permission approval** | `approval_mode` | Choice of `accept_edits`, `auto` or `skip_permissions` | Yes | No |
| GitHub Copilot CLI | **Permission approval** | `approval_mode` | Choice of `allow_all` | Yes | No |
| OpenCode | **Permission approval** | `approval_mode` | Choice of `ask` or `auto` | Yes | No |
| OpenCode | **Claude compatibility** | `claude_compatibility` | Switch, off until chosen | Yes | Yes |
| OpenCode | **Claude compatibility** > **Edit**, **Haiku** (see "Models for Claude agents in OpenCode" below) | `agent_model_haiku` | Model family: `same_family`, `parent`, or any family of a model provider the account offers; `same_family` until chosen | Yes | No |
| OpenCode | The same dialog, **Sonnet**, **Opus** and **Fable** | `agent_model_sonnet`, `agent_model_opus`, `agent_model_fable` | The same | Yes | No |
| Qwen Code | **Permission approval** | `approval_mode` | Choice of `plan`, `default`, `auto_edit`, `auto` or `yolo` | Yes | No |
| Qwen Code | **Claude Code instructions** | `claude_instructions` | Switch, off until chosen | Yes | Yes |
| Pi | Only the common Tags row | — | — | — | — |

A setting is one of three kinds:

- **A choice** takes one of the values its provider declares, or none. With none, which is where a choice setting whose
  provider declares no default starts, Octoboard passes no override and the agent applies its native configuration and
  resume behavior. The first option is the provider's own inheritance label where it has one, otherwise **Follow account
  configuration**. Codex's permission setting uses **Custom (config.toml)** (see "Approval modes" below). A declared
  choice may need the user's confirmation before it is saved. A choice setting with a default starts at it and offers no
  such first option: one of its values is always in effect.
- **A model family** is a choice with a default whose values are a few fixed ones and, besides them, the families of
  models the agent's account offers, by model provider. Those are read when the choices are shown, never with the
  settings. What is kept names the model provider and the family, never a version, and stays the user's choice when the
  account stops offering it.
- **A switch** is on or off. Until the user turns it, it follows the default its provider declares, on or off,
  whatever agents are added; every switch today is off until chosen. Once the user has turned the switch, that choice
  holds.

Octoboard keeps only the user's explicit choices, in the daemon, so every window shows the same and they survive a
restart; every window is given the **value in effect** of every setting of every agent: the user's choice or else the
setting's default, none for a choice setting without one. A stored choice the setting no longer takes is read as no
choice.

The agent's settings dialog has one row per setting, in the order the provider declares them, under the Tags row, except
that the settings of the models agents of another program run on have no rows: an **Edit** button on the row of the
compatibility switch they belong to, before the switch, opens the four of them in a dialog of their own (see "Models for
Claude agents" below). So Claude Code's dialog shows Permission approval, Codex compatibility, then Simple shell
commands; Codex's and OpenCode's show Permission approval, then Claude compatibility; Grok Build's shows Permission
approval, Claude compatibility, then Codex compatibility. A setting the window has no wording for is not shown; a choice
the window has no name for is offered by its value in words (a value `read_only` as "Read only"). Each row holds only
the setting's name with a "?" help tip saying what it does and, at the row's end, a selector for a choice or a switch
for a switch, named for the setting and the agent ("Permission approval for Codex"), after the Edit button where there
is one; no row carries a line of its own saying that it applies to every account of the agent, which the dialog
says once for all its rows (see "The agent settings dialog" in `docs/product/agent-accounts.md`). A provider can add a
general note about its sessions that applies whatever its settings are. The dialog shows it as a second line of
secondary text below the scope line. A choice is saved when selected, and its options are unavailable while the save is
unanswered. A switch is saved when turned and is unavailable while the save is unanswered — it looks disabled but stays
focusable — and keeps its position when the save fails. The switch always shows the value in effect. A failed save is
shown in an error alert titled for the setting ("Could not save the permission approval", "Could not save Claude
compatibility").

A value is read when a session of any account of the agent starts or resumes, including an account switch, and a legacy
pinned directory with no account reference included; a running process keeps what it was started with. Octoboard
writes none of the agents' configuration files for any of them.

Whether a configuration export carries a setting's explicit choice is the provider's to declare (see "The agent account
settings an export carries" in `docs/product/settings-in-a-configuration.md`); one it does not carry stays on this
machine. A setting whose turning on itself changes files outside Octoboard's own directory is not carried (see "What is
not configuration and never travels" in `docs/product/configuration-export-and-import.md`); none of today's does, since
Octoboard writes none of the agents' configuration files for them. Whether sessions may read a setting's value in effect is declared the same way; no session changes any of them, though
a console session may hold the compatibility switches at a console's, a project's or a session's level (see "Who reads
and changes what" and "Application settings: `get_settings` and `update_settings`" in
`docs/product/agent-settings-tools.md`).

A program on the daemon's host sets a choice with the control request `set_provider_setting`, naming the agent, the
setting id and the value — `true` or `false` for a switch, the choice's text for a choice setting, or `null` to clear
the choice, a setting with a default going back to it and any other choice setting to the agent's native configuration
and resume behavior. A setting the agent's provider does not declare, a value of the other kind, or a choice the setting
does not offer is refused as an unreadable request (`unreadable_request`). The confirmation a choice needs is asked for
by the window, not by the daemon, so this request saves such a choice at once.

## Models for Claude agents

An agent written for Claude Code names its model by tier (Haiku, Sonnet, Opus or Fable), which says what it may cost.
Codex's four settings say which **family** of Codex's models an agent of each tier runs on when Codex is given it: an agent
of an extension library plugin, or, with Claude compatibility on, one of the user's Claude Code configuration (see
"Codex's agents" in `docs/product/skills-and-plugins.md`). The choices are **Luna**, **Terra**, **Sol**, **Astra** and
**Same as the starting agent**, which keeps the model of the agent that starts it.

The four have no rows in Codex's settings dialog: an **Edit** button on the **Claude compatibility** row, before its
switch, opens them, read out as "Edit Models for Claude subagents". It is available whether the switch is on or off,
since the mapping also applies to the agents of plugins and to projects and sessions that turn the compatibility on for
themselves. A daemon that does not serve the switch has the button on a row of its own, named **Models for Claude
subagents**. Edit opens a dialog of its own over the settings: a short explanation, then the mapping in two columns,
**Claude model** (Haiku, Sonnet, Opus, Fable) and **Codex model family**, a select each. A choice is saved when picked,
as in a row; a failed save is shown in an error alert ("Could not save the model for Haiku subagents"). **Restore
defaults** clears every choice that differs from its default, each a save of its own: where one fails, the others are
restored all the same and one alert says so. It is unavailable, saying why, while every value is the default. Closing
the dialog leaves the settings dialog open, with focus on Edit.

A family is chosen, never a version: each launch takes the newest model of the family that the account offers, so a new
release needs no change here. Where the account offers none, the agent runs on the model of the agent that starts it and
the session says so (`agent_models_unmatched` in `docs/product/standing-session-notices.md`); choosing **Same as the
starting agent** says nothing.

They apply to these agents alone: what Codex's own agents run on in Claude Code is Claude Code's to say, below.

## Models for Codex agents

Claude Code's four settings say what an agent written for Codex runs on when Claude Code is given it with Codex
compatibility on (see "Codex's agents" under "Codex compatibility for Claude Code" in
`docs/product/compatibility-between-agents.md`), one for each family of Codex's models: **Luna**, **Terra**, **Sol** and
**Astra**, whatever the version the agent names. The choices are **Haiku**, **Sonnet**, **Opus**, **Fable** and **Same as
the starting agent**. A tier is chosen, never a version: Claude Code itself takes the newest model of it.

They are edited as Codex's are, from an **Edit** button on the **Codex compatibility** row, read out as "Edit Models for
Codex subagents", in a dialog of the same layout with the columns **Codex model** and **Claude model**. The button is
available whether the switch is on or off, since projects and sessions can turn the compatibility on for themselves.

An agent whose model is of none of the four families runs on the model of the agent that starts it and the session says
so (`agent_models_unmatched`); choosing **Same as the starting agent** says nothing. The two agents' settings are
independent: neither is derived from the other.

## Models for Claude agents in OpenCode

OpenCode's four settings say what an agent written for Claude Code runs on when OpenCode is given it with Claude
compatibility on (see "Compatibility for Pi, Qwen Code, GitHub Copilot CLI, Antigravity CLI and OpenCode" in
`docs/product/compatibility-between-agents.md`), one for each of **Haiku**, **Sonnet**, **Opus** and **Fable**. They are
edited as Codex's are, from an **Edit** button on the **Claude compatibility** row, read out as "Edit Models for Claude
subagents", in a dialog of the same layout with the columns **Claude model** and **Model family**. The choices are:

- **Same Claude family**, the default: the newest model of the family asked for at the model provider of the agent that
  starts it, or that agent's own model where its provider does not offer the family. Falling back is not told of.
- **Same as the starting agent**.
- **A family of any model provider the account offers**, under the provider's name, as `openai/gpt-luna`: the newest model
  of it when the agent is started. The names are the ids OpenCode itself uses. The list has a search field.

The newest model is the one with the highest version in its id. A special edition, such as a preview, a faster one or one
for images, is taken only where the family has no plain model, whatever its version: `gemini-2.5-pro` comes before
`gemini-3.1-pro-preview`.

Only families with a model that can call tools and is not deprecated are listed. They are read when the dialog opens,
never with the settings, and a list read is used again for ten minutes. Reading asks no model anything, but with
OpenCode 2 it starts a server of OpenCode's own for a moment, reachable from the daemon's machine alone, which loads the
user's OpenCode plugins; their MCP servers are not started. While the families are read, which may take up to 30
seconds, the four selects are locked and show the values in effect. Where they could not be read, a warning mark after
**Model family** says why and offers **Try again**; where the account offers none, a line under the mapping says so. In
both cases the two fixed choices can be picked. A family chosen earlier that the account no longer offers stays chosen,
marked **Unavailable** once the families are known, until the user picks another; an agent then runs on the model of the
agent that starts it and the session says so (`agent_models_unmatched` in `docs/product/standing-session-notices.md`).

OpenCode has one account in Octoboard, which holds the sign-ins to all of its model providers, so the families are those
of that account.

## Models for agents in Grok Build

Grok Build can be given the agents of both, so it has eight such settings: four for the tiers an agent written for Claude
Code names (an extension library plugin's agent included) and four for the families one written for Codex names. The
choices are the same for all: **Grok**, the newest version of Grok's model that the account offers; **Grok Fast**, the
newest of its faster variants; and **Same as the starting agent**. Grok's models are versions of one family rather than
tiers, so none of the eight has a match of its own, and all are **Same as the starting agent** until chosen.

Each four are edited as the other agents' are, from an **Edit** button on the row of their compatibility switch, read out
as "Edit Models for Claude subagents" and "Edit Models for Codex subagents", in a dialog of the same layout whose second
column is **Grok model**. The buttons are available whether the switches are on or off.

What the account offers is read from the list Grok Build cached when Octoboard last read the account's models, else
from the cache in the account's own directory. Where neither is there, as for an account never signed in, or the list has
no model of the choice, the agent runs on the model of the agent that starts it and the session says so
(`agent_models_unmatched`); choosing **Same as the starting agent** says nothing. An agent that names a model of Grok's
itself runs on that model, and a model the user's own Grok configuration gives an agent by name comes before the
settings.

## Approval modes

Antigravity CLI offers Accept edits, Auto and Skip permissions. It offers no Plan setting because the measured Plan mode still let a file edit reach the approval prompt. GitHub Copilot CLI can ask as usual or approve all tools. OpenCode offers Ask and Auto. Qwen Code exposes its native approval modes. Pi follows its native approval behavior and has no approval-mode setting.

How Claude Code, Codex and Grok Build handle permission requests and access: the **Permission approval** row of each
agent's settings dialog, a provider setting of the choice kind (see "Provider settings" above).

All three permission menus show a short secondary explanation under every option, including the inheritance option.
Native summaries retain the original English wording for Codex and Grok Build and the original English and Simplified
Chinese wording for Claude Code; other locales translate the English source. Claude Code's and Grok Build's Follow
account configuration are Octoboard choices with their own explanation. The notes wrap within the expanded list; the
closed selector shows only the selected label. Assistive technology receives the explanation as a separate description,
keeping the option's name to its label and reading the explanation once.

The native summaries contain no added qualifiers. Each agent's separate help has two spaced paragraphs. The first
explains that changes take effect on the next session start or resume and permissions apply on the computer running the
session. The second explains the agent's native configuration and resume behavior: Codex's Custom distinction between
new and resumed sessions, Claude Code's native rules and explicit-mode precedence, and Grok Build's native rules and
fallback from Auto to Ask when its native feature is unavailable. Permission grants and safeguards are explained in the
risk confirmations.

An approval mode chosen here is not applied to a launch started without Octoboard's additions, nor, for Codex, to a
launch started again without the permission preset after Codex refused it as it started: the agent's own
configuration then decides what the session may do, and the banner over the session's conversation view says so (see `docs/product/launching-without-octoboards-additions.md` and "When Codex exits as it starts" in
`docs/product/per-agent-launch-specifics.md`).

Codex's choices, in menu order:

- **Custom (config.toml)** passes no permission override. This is the initial choice. New sessions use the account's own
  native configuration; resumed sessions retain their saved native permissions. Selecting Custom does not reset a
  resumed conversation's saved permissions to the account's current configuration. Select an explicit preset to replace
  saved permissions on the next launch or resume.

- **Ask for approval** (`user`) uses Codex's built-in workspace permission profile, its `on-request` approval policy and
  the user as reviewer. It permits work inside the workspace and asks before actions beyond that boundary.

- **Approve for me** (`auto_review`) uses the same workspace profile and approval policy, with automatic review of
  eligible approval requests. Automatic review can still lead to a request for manual approval.

- **Full access** (`full_access`) uses Codex's built-in unrestricted permission profile and `never` approval policy. It
  removes Codex's sandbox restrictions and permission approval for file and internet access.

Claude Code's choices, in menu order:

- **Follow account configuration** passes no permission-mode override. This is the initial choice. Claude Code decides
  the mode using its native configuration and resume rules. A resume may restore a saved mode under those rules, with
  exceptions such as bypass not being restored solely from the saved mode and auto depending on account eligibility.
  Selecting an explicit mode takes precedence over the saved mode.

- **Auto** (`auto`) uses Claude Code's auto mode, where a classifier reviews actions. Whether auto mode is available to
  an account is Claude Code's own decision; Octoboard only asks for it.

- **Manual** (`manual`) asks for actions that Claude Code's permission rules have not already allowed.

- **Accept edits** (`accept_edits`) automatically accepts file edits and the filesystem operations Claude Code permits
  in this mode; other actions remain subject to its permission rules.

- **Plan** (`plan`) starts Claude Code in its planning mode, for preparing a plan before making changes.

- **Bypass permissions** (`bypass`) skips routine permission prompts, including for tools that change or delete files.
  Explicit permission rules and Claude Code's built-in safeguards still apply.

Grok Build's choices, in menu order:

- **Follow account configuration** passes no permission-mode override. This is the initial choice. Grok Build uses its
  native configuration and resume rules.

- **Ask** (`ask`) requests permission for tool calls that are not already allowed.

- **Auto** (`auto`) uses Grok Build's classifier to approve safe tool calls; dangerous calls can still ask. The native
  feature decides its availability and falls back to Ask when unavailable.

- **Always-approve** (`always_approve`) approves tool calls without routine prompts, including calls that change or
  delete files. Deny rules and hooks still apply. Permission mode is separate from sandboxing; this setting does not
  disable a sandbox or make a sandboxed launch compatible with Octoboard.

An explicit preset or mode is passed on every launch and resume without writing the agent's configuration files. The
concrete launch parameters are in "How each agent is given the injection" in
`docs/product/per-agent-launch-specifics.md`. Claude Code and Codex pre-approve Octoboard's own tools under every
choice; Grok Build receives no such grant. The agents' explicit rules and each tool's own refusals still apply (see
"Claude Code", "Codex" and "Grok Build" in that document).

**Full access**, **Bypass permissions** and **Always-approve** are saved only once the user accepts a destructive
confirmation that names the agent and explains the scope of the permission grant across all of its accounts. The confirm
button carries the choice's own name. Cancelling, Escape included, leaves the choice as it was. If saving fails, an
error alert appears over the confirmation, which stays open, and the stored choice stays unchanged. Accepting Bypass
permissions also accepts Claude Code's own blocking startup warning for that mode, for the launch alone.

A configuration export that includes the accounts carries every explicit choice, and an import of the accounts applies
them, including Full access, Bypass permissions and Always-approve, without this separate confirmation. The import
review names the choice beforehand (see "The agent account settings are applied with the accounts" in
`docs/product/settings-in-a-configuration.md`). No session can read or change these settings.

## Claude compatibility

Whether an agent other than Claude Code — Codex, Grok Build and OpenCode — has its sessions load Claude Code's
configuration as well as its own. For Codex and Grok Build that is Claude Code's instructions (`CLAUDE.md` and rules),
skills, agents, commands and MCP servers, and following Claude Code's hooks and permissions; for OpenCode, Claude Code's
instructions, skills and agents. Qwen Code has a **Claude Code instructions** switch of its own instead, which adds
Claude Code's instruction file to those its launch reads. What Antigravity CLI, GitHub Copilot CLI and Pi, which have no
switch, read of Claude Code's by themselves is in "Compatibility for Pi, Qwen Code, GitHub Copilot CLI, Antigravity CLI
and OpenCode" in `docs/product/compatibility-between-agents.md`. It is the **Claude compatibility** row of each one's
settings dialog, a provider setting of the switch kind (see "Provider settings" above): under the Permission approval
row, and never in Claude Code's dialog, which has no such setting. The row is there whether or not Claude Code is an
added agent. Its help tip ("About Claude compatibility") says what the setting does whatever the switch's position: when
on, the agent's sessions load Claude Code's instructions, skills, agents, commands and MCP servers and follow its hooks
and permissions; when off, they follow only their own configuration. For Codex it adds that Octoboard passes these in
when a session starts or resumes, so a change takes effect then; for Grok Build, that Octoboard turns on the Claude
support built into Grok Build, and that a change takes effect when a session next starts or resumes. For OpenCode it
says that its sessions load Claude Code's instructions, skills and agents when on, and that a change takes effect when a
session next starts or resumes.

**Until the user chooses** for an agent, it is **off**, for every agent that has it, whichever agents are added. Off,
Octoboard passes Codex nothing for it, and OpenCode is kept from reading Claude Code's instructions and skills. For Grok
Build, off means Octoboard sets nothing either way and Grok follows its own configuration, whose own Claude Code support
is on unless the user turns it off there; so a Grok Build session may load Claude Code's configuration with the switch
off, and turning the switch on makes sure it does. Agents are the one part Grok's configuration does not turn off: Grok
Build starts those in Claude Code's `agents` directories whatever its own setting for them says, and with the switch off
they run on the model of the agent that starts them.

This row is the agent-level value: a console, a project or a session can hold its own value for the switch, which wins
over this one for the sessions it covers (see `docs/product/compatibility-switches-in-launch-settings.md`). What a
launch is given for it is in "Claude compatibility for Codex", "Claude compatibility for Grok Build" and "Claude Code's
agents in OpenCode" in `docs/product/compatibility-between-agents.md`.

A console session may read the agent-level value in effect, unlike the approval modes, but not change it (see
"Application settings: `get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md`), and a
configuration export that includes the accounts carries the explicit choices (see "The agent account settings an export
carries" in `docs/product/settings-in-a-configuration.md`).

## Codex compatibility

Whether Claude Code and Grok Build have their sessions load Codex's configuration as well as their own: Codex's
instructions (`AGENTS.md` and rules), skills, agents, custom prompts and MCP servers, and following Codex's hooks. It is
the **Codex compatibility** row of each one's settings dialog, a provider setting of the switch kind (see "Provider
settings" above): under the Permission approval row for Claude Code, under the Claude compatibility row for Grok Build,
and never in Codex's dialog, which has no such setting. The row is there whether or not Codex is an added agent.

Its help tip ("About Codex compatibility") says what the setting does whatever the switch's position. For Claude Code:
when on, its sessions load Codex's instructions, skills, agents, custom prompts and MCP servers and follow Codex's
hooks; when off, they follow only their own configuration; Octoboard passes these in when a session starts or resumes,
so a change takes effect then. For Grok Build: when on, its sessions load Codex's instructions, skills, agents and MCP
servers, use Codex's custom prompts when asked for one by name and follow Codex's hooks; when off, they follow only
their own configuration; Octoboard passes these in when a session starts, and a resumed session picks up a change to the
MCP servers, skills and agents only.

**Until the user chooses** for an agent, it is **off**, for Claude Code and Grok Build alike, whichever agents are
added. Off, Octoboard passes nothing for it.

This row is the agent-level value: a console, a project or a session can hold its own value for the switch, which
wins over this one for the sessions it covers (see `docs/product/compatibility-switches-in-launch-settings.md`). What a
launch is given for it is in "Codex compatibility for Claude Code" and "Codex compatibility for Grok Build" in
`docs/product/compatibility-between-agents.md`.

Like Claude compatibility, a console session may read the agent-level value in effect but not change it (see "Application settings:
`get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md`), and a configuration export that
includes the accounts carries the explicit choices (see "The agent account settings an export carries" in
`docs/product/settings-in-a-configuration.md`).

## Simple shell commands

Whether Claude Code's sessions are asked to keep their shell commands simple enough for Claude Code's own permission
check to read. Claude Code stops to ask the user to approve a shell command it cannot fully read — one with a heredoc,
or a chain such as `cd … && …` — since it cannot check every part of it against the permission rules, so a session can
sit waiting for that approval. It is the **Simple shell commands** row of Claude Code's settings dialog, a provider
setting of the switch kind (see "Provider settings" above): the last row, under the Codex compatibility row. Codex's
and Grok Build's dialogs have no such setting.

Its help tip ("About simple shell commands") says what the setting does whatever the switch's position: it keeps
Claude Code's sessions from stopping to wait for the user's approval when they run shell commands, Claude Code asking
for approval of a command it cannot fully read, such as one with a heredoc; when on, sessions are asked to keep their
commands simple, for example by saving a script to a file and running it; Octoboard passes this in when a session
starts or resumes, so a change takes effect then. A failed save is shown in an error alert titled "Could not save
simple shell commands".

**Until the user chooses**, it is **off**, and Octoboard passes nothing for it. While it is on, every launch of a
session of any Claude Code account, a resume included, adds one instruction to the role description Octoboard passes
Claude Code (see "How each agent is given the injection" in `docs/product/per-agent-launch-specifics.md`): keep Bash
commands simple enough for Claude Code's permission check to read — write scripts and multi-line content to a file with
the Write tool instead of a heredoc, run them by absolute path, and avoid `cd … &&` chains. It is an instruction to the
session and nothing else: the launch is otherwise the same, no permission rule or approval mode changes, and a command
Claude Code cannot read still asks for approval.

It is not a compatibility switch, so no console, project or session holds a value of its own for it: the agent-level
value is the only one. Like the compatibility switches, a console session may read the value in effect but not change
it (see "Application settings: `get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md`), and a
configuration export that includes the accounts carries the explicit choice (see "The agent account settings an export
carries" in `docs/product/settings-in-a-configuration.md`).
