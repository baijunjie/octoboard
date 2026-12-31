# Settings tools for agents

Octoboard's MCP server (see `docs/product/hub-orchestration.md`) lets a session read the settings the user configures
in the UI, and lets a hub session change most of them. A change made through these tools is checked and refused
exactly as the same change made in the UI is, and reaches every open window the same way. Which role is offered which
tool is in the tool tables of `docs/product/hub-orchestration.md`, and the reads every role has are in
`docs/product/what-every-session-reads.md`; this document says what the settings tools do.

## Who reads and changes what

These rules apply to sessions running inside Octoboard. For a connector acting as the user,
see "Settings and other user actions" in `docs/product/external-mcp.md`.

- **A hub session** reads and changes its own workspace, that workspace's projects and the application-wide settings.
  It changes nothing of another workspace.
- **A project session**, bound or not, reads its own project's settings with `get_project`, which takes no `project`
  and answers for no other project; its only argument is an optional `refresh`, which checks the project's git status
  first (see "Reading the status from a session" in `docs/product/project-git-status.md`). It changes no setting, not
  even its own project's description or tags. This is by design: a project's settings are changed only by a hub
  session (or by the user).
- **Every session**, of either kind, reads the settings of every project of its own workspace with `list_projects`; of
  another workspace's projects it reads only each one's id, name, description and tags (see "Listing a workspace's
  projects" in `docs/product/what-every-session-reads.md`).
- **Octoboard's memory** is not a setting: while it is on, a hub session reads and writes its workspace's memory, and
  a project session its project's place's, with the memory tools, not the settings tools (see "The memory tools" in
  `docs/product/memory.md`).

**One rule decides which settings the tools expose: the settings of Settings' Agent behavior and Agent accounts
sections, and the permission settings (approval modes, trusted folders and a project's trust permission), are the user's
alone, as are removing a project, creating or deleting a workspace and a workspace's hub session instructions; an agent
may help the user configure everything else.**
Every setting of a workspace, its projects and the application that the sections below list as changeable is exposed under
that rule. What is the user's alone is never changed through these tools, by any session:

- setting a project's trust permission directly. A path change clears it as described below.
- removing a project;
- creating or deleting a workspace;
- reading, setting or clearing a workspace's hub session instructions (see "Hub session instructions" in
  `docs/product/workspaces.md`);
- adding, editing or removing an account, or turning one off or back on;
- adding or removing a trusted folder;
- managing Direct access, device pairings, external MCP access or its tokens (see "Direct connection"
  and "MCP" in `docs/product/remote-access-settings.md`).
- turning Allow apps to connect over SSH or Allow browser access of the desktop application's daemon on or off, changing its
  browser port, or rotating its owner key, none of which the tools read either (see `docs/product/remote-access-settings.md`), since opening the computer
  to other devices is the user's own choice;
- adding, removing or reordering agents (see "Added agents" and "Reordering and removing an agent" in
  `docs/product/agent-accounts.md`), since the list of added agents decides whether a new session of an agent may be
  opened, or a session handed off to it, at all, from the window or by an agent's tool: a session could otherwise add an
  agent the user removed or never added and start sessions on it, and which agents Octoboard runs, and in what order
  they are offered, is the user's own choice;
- changing whether a new session's account is chosen automatically (see "Automatically select an account" in
  `docs/product/opening-sessions.md`), an agent's provider settings (see "Provider settings" in
  `docs/product/per-agent-settings.md`) or an agent's tags (see "Agent tags" in the same document), since which agents
  and accounts spend the user's quota, and how, is the user's choice. `get_settings` still returns the first and the
  last, and the provider settings their provider lets sessions read — the compatibility switches and Claude Code's
  Simple shell commands, not the approval mode or the models another agent's agents run on — read-only: a session weighs
  the compatibility switches when it chooses an agent or an account. The compatibility switches alone are open to agents
  at the levels that also hold a model and effort — a workspace's two launch sets, a project's, a session's — where a
  level's own value wins over the agent-level one (see `docs/product/compatibility-switches-in-launch-settings.md`): the
  tools that take a model and effort take the switches beside them (see "Accounts and launch settings in arguments and
  results" below). The agent-level value stays the user's;
- reading or changing Claude Code's or Grok Build's approval mode or Codex's permission preset (see "Approval modes" in
  `docs/product/per-agent-settings.md`), since a session could otherwise lift the permission prompts of the sessions
  launched after it, its own next resume included, for instance by switching Claude Code to Bypass permissions, Codex
  to Full access or Grok Build to Always-approve;
- reading or changing whether session requests, resume requests, account switches, handoffs or scheduled task changes
  are approved automatically (see "Approving requests automatically" in `docs/product/session-requests.md`), since a
  session could otherwise approve its own requests;
- reading or changing whether usage windows are started automatically (see "Start usage windows automatically" in
  `docs/product/starting-usage-windows.md`), since that spends the user's quota;
- reading or changing whether sessions are switched to another account at the usage limit (see "Automatically switch
  accounts at the usage limit" in `docs/product/automatic-account-switch.md`), since that ends sessions' processes and spends another
  account's quota without asking;
- reading or changing whether sessions are asked to put their questions as choices (see "Ask in the Questions card" in
  `docs/product/agent-behavior-settings.md`), since that shapes what sessions are told, and a session could otherwise switch off the
  rule it is given;
- reading or changing whether sessions are kept to their own project (see "Keep sessions to their own project" in
  `docs/product/agent-behavior-settings.md`), since a session could otherwise switch off the check that stops it.

These choices stay with the user. A project's source and host stay fixed, and Octoboard reads the remote URL
from Git. Only a hub session can request a directory change with `migrate_project`, which always requires
approval and clears the project's own trust permission on a path change (see "Requesting a migration from a
hub session" in `docs/product/migrating-projects.md`).

The tools leave window settings alone. These include the theme, Markdown style, conversation view font size,
window language, keyboard shortcuts, background operation, menu bar icon and the desktop application's
update channel and automatic update check. System settings such as Launch at login also stay with the user.

`settings_guide`, which the hub session's instructions point it to before it adds a project or changes a setting,
tells it that projects, its workspace and the application settings belong to the user: it changes one only when asked
to, says what it changed, and treats accounts and trusted folders as read-only. The guide lists the settings tools, each
with when to use it (see "The guides of the tool families" in `docs/product/hub-orchestration.md`).

## Accounts and launch settings in arguments and results

Two shapes are shared by every tool that reads or sets an account or a model and reasoning effort.

**`accounts`** is an object keyed by agent (`claude`, `codex`, `grok`). In an argument, an agent left out is left as it
is. Each value is:

- for a project: `inherit` (the workspace's reference for that agent), `default` (the agent's default account), or an
  account of that agent by id or by name;
- for a workspace: `default` or `null` (the agent's default account), or an account of that agent by id or by name.

A name is looked up among that agent's own accounts, compared as account names are (trimmed and ignoring letter case,
see "Adding, editing and removing an account" in `docs/product/agent-accounts.md`). An account of another agent is
refused as an unknown account.
Results always name an account by its id, and say `inherit` or `default` for the other states. The three states a
project's account can be in are in "The project's account, model and reasoning effort" in
`docs/product/projects.md`.

**`launch`** is an object keyed by agent, each value `{"model": …, "effort": …, "compatibility": …}`. In an argument, a
field left out is left as it is, and `null` or a blank string is the agent's own default. A model or effort that is
being changed must be one the agent offers, under the rules in "The Advanced section" in
`docs/product/model-and-reasoning-effort.md`. Results give every agent, with `null` for an unset value.

`compatibility` is an object of the agent's compatibility switches by setting id (see
`docs/product/compatibility-switches-in-launch-settings.md`): `true` or `false` holds that value at this level, `null`
goes back to following the level behind it, and a switch left out is left as it is. A setting that is not one of that
agent's compatibility switches, or a value other than those three, is a tool error and nothing is changed; this holds
even where models and efforts go unchecked. In results it holds only the switches the level holds, `{}` when it holds
none; `get_project`'s `effective` is the exception (see "A project's settings" below).

The tools that act on one session take the same `compatibility` object as an argument of its own, beside `model` and
`effort`: `open_session`, `request_session`, `request_resume_session`, `handoff_session`, `resume_session` and
`set_session_model` (see the tool tables in `docs/product/hub-orchestration.md`). There it holds or clears the
session's own values, a switch left out keeping what the session has, and it is checked against the session's agent —
the one finally selected, for a session not yet opened. A session's records report `compatibility`, the switches it
holds its own value for, where it holds any (see "Session records" in `docs/product/what-every-session-reads.md`).

**The default agent and account settings are not a guarantee of what a session's own sessions run on.** The tools
describe a project's `default_agent` and `accounts`, a workspace's `default_agent`, `project_session_agent` and
`accounts`, and what `get_workspace` and `get_project` return — `get_project`'s `effective` included — as applying to
sessions opened without a choice. A project session's `open_session`, and its `request_session` in its own workspace,
instead use the caller's agent; a hub session starting a project session uses the project's default, and its request
for a hub session in its own workspace uses its own agent. The account, which can be another of the agent's when the
default one cannot be used, and the agent follow "The agent and account of a session a session starts" in
`docs/product/hub-orchestration.md`, which also says when the tools tell a session to name an agent or an account
itself.

## A project's settings

`list_projects` for the caller's own workspace, `get_project`, `add_project` and `update_project` give a project as the
same set of fields:

| Field | Contents |
|---|---|
| `project` | The project's id. |
| `name` | Its name. |
| `description` | What the project is for, as the user or the hub session gave it (see "The project's description" in `docs/product/projects.md`), or `null` when it has none. |
| `host` | The host it is bound to. |
| `path` | Its directory. |
| `source` | How it was associated: `local`, `parent` or `git`. |
| `remote_url` | The recorded remote URL (see "The project's remote URL" in `docs/product/projects.md`), or `null`, always without any credential it carries. |
| `default_agent` | Its own default agent, or `null` when it follows the workspace's `project_session_agent`, else its `default_agent`. |
| `pinned` | Whether it is pinned. |
| `tags` | Its tags. |
| `trust_consent` | Whether the user has given the trust permission for it (see "The trust permission" in `docs/product/folder-trust.md`). Read-only. |
| `accounts` | Its account setting for every agent, as above. |
| `launch` | Its model, reasoning effort and held compatibility switches for every agent, as above; for a value it leaves unset, its sessions take its workspace's `project_session_launch` (see "The workspace's own settings: `get_workspace` and `update_workspace`" below). |
| `effective` | What `default_agent`, `accounts` and `launch` resolve to under the project's workspace, worked out as a launch works them out, as `{"default_agent": …, "accounts": …, "launch": …}`: the agent a session opened in the project without a choice runs on (the project's own, else the workspace's `project_session_agent`, else its `default_agent`); for every agent the account such a session of it gets, by id, or `default` for the agent's default account (the project's own, else the workspace's); and for every agent the model and reasoning effort it gets (each the project's own, else the workspace's `project_session_launch`; `null` is the agent's own default) and under `compatibility` the value of every compatibility switch of that agent, `true` or `false` (the project's own, else the workspace's `project_session_launch`, else the agent-level value). A session's own choices come before these at a launch, and so do the agent and account automatic selection picks and the starting session's own agent and account (see "The agent and account of a session a session starts" in `docs/product/hub-orchestration.md`). |
| `git_workflow` | Its git workflow settings (see `docs/product/git-workflow-settings.md`) as `{"override": …, "effective": …}`: under `override` the project's own value for each of `development`, `squash_before_delivery`, `rebase_before_delivery`, `delivery` and `revert_gate`, `null` for one it leaves to the application-wide value; under `effective` the five resolved values for it now (`squash_before_delivery`, `rebase_before_delivery` and `delivery` apply only while `development` is not `in_place`; `revert_gate` applies whatever `development` is). |

Each also carries `git_status`, the project's git state as the daemon last read it, read-only (see "Reading the status
from a session" in `docs/product/project-git-status.md`).

`list_projects` adds the sessions running in each project (see "Listing a workspace's projects" in
`docs/product/what-every-session-reads.md`).

**A credential is never shown.** For an `http`, `https` or `git` URL everything before the host's `@` is removed, so
`https://user:token@example.com/r.git` reads `https://example.com/r.git`. For an `ssh` URL only a password is removed:
the user in `ssh://git@example.com/r.git` names the remote and stays. A URL of any other shape is given as recorded.

## Adding a project with its settings

The hub session's `add_project` associates projects from the same three sources as the user's form (see "Associating
a project" in `docs/product/projects.md`), and besides the location takes the settings the form does: `name`,
`description`, `default_agent`, `tags`, `accounts`, `launch`, `pinned` and `git_workflow` (the project's own git
workflow settings, as `update_project` takes them, except that an item left out or `null` follows the application-wide
value; see "A project's own git workflow settings" in `docs/product/git-workflow-settings.md`). Every project one call
adds takes the same settings, except that `name` and `description` apply only when a single project is associated (see
"Project names" in `docs/product/projects.md`). A blank `name` or `description` counts as none given, and so does a
`description` of `null`. The call answers with each added project's settings.

Explicit text follows "Project names" and "The project's description" in `docs/product/projects.md`. Overlong text is
refused before anything is cloned or stored; text ignored for several parent-directory projects is not checked.

A `git` association's `remote_url` is held to a stricter rule than the form's:

- it must be a URL a configuration document may be cloned from (see "What may be cloned from" in
  `docs/product/configuration-export-and-import.md`);
- it must carry no credential, in the sense of the section above. The clone uses the user's own git credentials.

Either refusal is a tool error naming the URL without its credential, and nothing is cloned.

## Changing a project: `update_project`

Takes `project` — an id, or a name that names exactly one project of the workspace — and any of:

| Argument | Effect |
|---|---|
| `name` | The new name. A blank one is refused. |
| `description` | The new description, stored trimmed; `null` or a blank string removes it. |
| `tags` | Replaces the whole tag list; an empty list removes every tag. |
| `add_tags` | Adds tags to those the project has. |
| `remove_tags` | Removes tags, matched ignoring letter case. |
| `pinned` | Pins or unpins it. |
| `default_agent` | An agent, or `null` to follow the workspace's again (its `project_session_agent`, else its `default_agent`). |
| `accounts`, `launch` | As above. |
| `git_workflow` | An object of any of `development` (`in_place`, `branch` or `worktree`), `squash_before_delivery` (`true` or `false`), `rebase_before_delivery` (`true` or `false`), `delivery` (`ask`, `merge`, `merge_and_push` or `pull_request`) and `revert_gate` (`true` or `false`); each item given becomes the project's own value, `null` for an item puts it back to following the application-wide value, and an item left out stays as it is. |

`tags` beside `add_tags` or `remove_tags` is refused. Tags end up normalised as in `docs/product/project-tags.md`.
Anything left out is left as it is, and the call answers with the project's settings as stored.

Changed text follows the limits and unchanged-text compatibility rules in "Editing a project" in
`docs/product/projects.md`.

## The workspace's own settings: `get_workspace` and `update_workspace`

`get_workspace` answers with the calling hub session's own workspace: `workspace` (its id), `name`, `default_agent` — the
default agent for hub sessions — `project_session_agent` — the default agent for project sessions, `null` while it
follows `default_agent` (see `docs/product/workspaces.md`) — `accounts`, `launch` — the model, reasoning effort and held
compatibility switches of the workspace's hub sessions — `project_session_launch` — in the same shape, what a project
session takes for each value neither it nor its project sets — `has_icon`, whether it has an avatar, and `workdir`, its
working directory. Neither the avatar itself nor the workspace's hub session instructions are ever returned.

`update_workspace` takes any of `name` (a blank one is refused), `default_agent` (an agent; it cannot be cleared),
`project_session_agent` (an agent, or `null` to follow `default_agent` again), `accounts`, `launch`,
`project_session_launch` and `icon` — the workspace's avatar, as an image `data:` URL under the rules in "Avatar" in
`docs/product/workspaces.md`, or `null` or a blank string to remove it — leaves the rest as it is, and answers as
`get_workspace` does.

## Application settings: `get_settings` and `update_settings`

`get_settings` answers with:

| Field | Contents |
|---|---|
| `auto_close_idle_shell_terminals` | Whether explicitly closing a Terminal panel closes its idle terminals (see "Closing the panel" in `docs/product/terminal-panel.md`). |
| `auto_pull_repositories` | Whether the local branches of projects' repositories that are behind their upstream are pulled (fast-forwarded) on their own (see "Automatically pulling repositories" in `docs/product/project-git-status.md`). |
| `auto_delete_unresumable_archives` | Whether archived sessions whose conversation is gone are deleted on their own (see "Deleting archived sessions whose conversation is gone" in `docs/product/deleting-sessions.md`). |
| `resume_sessions_on_start` | Whether, when the daemon starts, the interrupted sessions are resumed on their own (see "Resume sessions on start" in `docs/product/general-settings.md` and "Resuming the interrupted sessions at start" in `docs/product/archiving-and-resuming-sessions.md`). |
| `keep_awake` | Prevent sleep: whether the daemon keeps the computer it runs on awake (see "Prevent sleep" in `docs/product/general-settings.md`). |
| `keep_awake_when` | When Prevent sleep holds: `always`, or `working` for while any session is working (see "When the computer is kept awake" in `docs/product/keeping-the-computer-awake.md`). |
| `daemon_update_check` | Whether a daemon that updates itself checks for a newer release by itself, `true` unless the user turned it off (see "Check for updates automatically" in `docs/product/update-settings.md` and "When the daemon checks" in `docs/product/server-form-updates.md`). Held by every daemon, but only a daemon that updates itself acts on it. |
| `daemon_update_channel` | The release channel that daemon follows, `stable` (the default) or `beta` (see "Channels" in `docs/product/server-form-updates.md`). |
| `notify_session_waiting` | Whether a session that starts waiting for the user raises a system notification in the user's windows, `true` unless changed; the raised hand and the Dock badge do not depend on it (see "The Sessions group" in `docs/product/notification-settings.md`). |
| `notify_scheduled_task_failed`, `notify_scheduled_task_condition_not_met`, `notify_scheduled_task_started` | Whether a scheduled task's run that failed, whose script ended with its condition not met so that no session started, or that started its session raises a system notification in the user's windows; the first `true`, the other two `false`, unless changed (see "The Scheduled tasks group" in `docs/product/notification-settings.md`). |
| `memory_enabled` | Whether Octoboard's memory is on, `false` unless the user or a session turned it on (see "Turning the memory on and off" in `docs/product/memory.md`). |
| `auto_select_account` | Whether a new session whose account was not named starts from the account of its agent whose weekly quota resets soonest, rather than from the one it inherits; either way another usable account of the same agent is taken when that one cannot be used (see "Which account a session uses" and "Automatically select an account" in `docs/product/opening-sessions.md`). Read-only. |
| `interface_language` | The language the daemon holds, which every window of that daemon shows and sessions are told to talk to the user in, as its tag, or `null` while it holds none (see "The language the daemon holds" in `docs/product/language.md`). |
| `default_clone_dir` | The default clone directory (see "Default clone directory" in `docs/product/git-settings.md`). |
| `git_workflow` | The application-wide git workflow settings, as `development`, `squash_before_delivery`, `rebase_before_delivery`, `delivery` and `revert_gate` (see "The five settings" in `docs/product/git-workflow-settings.md`); `squash_before_delivery`, `rebase_before_delivery` and `delivery` apply only while `development` is not `in_place`; `revert_gate` applies whatever `development` is. |
| `provider_settings` | For each agent whose provider declares settings that sessions may read, by its name (`claude`, `codex`, `grok`, `opencode`, `qwen`), each such setting by its id with its value in effect, the default included while the user has made no choice: today `claude_compatibility` for Codex, Grok Build and OpenCode, whether the agent's sessions load Claude Code's configuration, `claude_instructions` for Qwen Code, whether they read Claude Code's instruction file, `codex_compatibility` for Claude Code and Grok Build, whether they load Codex's, and `simple_shell_commands` for Claude Code, whether its sessions are asked to keep their shell commands simple, each `true` or `false` (see "Provider settings", "Claude compatibility", "Codex compatibility" and "Simple shell commands" in `docs/product/per-agent-settings.md`), as in `{"claude": {"codex_compatibility": false, "simple_shell_commands": false}, "codex": {"claude_compatibility": false}, "grok": {"claude_compatibility": false, "codex_compatibility": false}, "opencode": {"claude_compatibility": false}, "qwen": {"claude_instructions": false}}`. An agent with no such setting has no entry. Read-only. |
| `agent_tags` | For each added agent that has tags, by its name (`claude`, `codex`, `grok`), its tags as a list, in the user's order (see "Agent tags" in `docs/product/per-agent-settings.md`); every agent's while the list of added agents is undecided. An agent without tags, and a removed agent, has no entry. Read-only. |
| `accounts` | Every account, each with `id`, `agent`, `name`, `default` and `disabled`, which is true for an account the user turned off, so that no new session can be opened on it (see "Turning an account off" in `docs/product/agent-accounts.md`). Each agent's accounts come in the order automatic account selection takes them in: the user's order of that agent's accounts, then those that order does not name (see "Which account a session uses" in `docs/product/opening-sessions.md`). The default account is listed with the id `default` and, as its `name`, the name the user gave it, else `Default` (see "The default account" in `docs/product/agent-accounts.md`). An account's directory is never given. |
| `trusted_directories` | The trusted folders (see "Trusted folders" in `docs/product/folder-trust.md`). Read-only. |

`update_settings` takes `auto_close_idle_shell_terminals`, `auto_pull_repositories`,
`auto_delete_unresumable_archives`, `resume_sessions_on_start`, `keep_awake`, `keep_awake_when`, `daemon_update_check`,
`daemon_update_channel`, `notify_session_waiting`, `notify_scheduled_task_failed`,
`notify_scheduled_task_condition_not_met`, `notify_scheduled_task_started`, `memory_enabled`, `interface_language`, `default_clone_dir` and `git_workflow`, under the rules of the same
settings in Settings: the switches take `true` or `false`, `keep_awake_when` is `always` or `working` and
`daemon_update_channel` is `stable` or `beta` (any other text is refused, surrounding whitespace ignored), a clone
directory must be absolute or start with `~/`, and a blank one goes back to the built-in default. `interface_language`
is a tag of an offered language (see "The offered languages" in `docs/product/language.md`), surrounding whitespace
ignored; any other text, a blank one included, is refused. It changes the language the daemon holds, as a pick in
Settings does, and every open window of that daemon switches to it.
`git_workflow` is an object of any of the five git workflow settings, with the values `update_project`'s takes
(`squash_before_delivery`, `rebase_before_delivery` and `delivery` apply only while `development` is not `in_place`, and
keep their values while it is); an item left out, or given as `null`, stays as it is. A refused value leaves the others
unapplied too. An `auto_approve_session_requests`, `auto_approve_resume_requests`, `auto_approve_branch_claims`,
`auto_approve_extension_changes`, `auto_approve_account_switches`, `auto_approve_handoffs`, `auto_approve_scheduled_task_changes`,
`auto_start_quota_windows`, `auto_switch_on_usage_limit`, `ask_questions_as_choices`,
`keep_sessions_in_own_project`, `auto_select_account`, `provider_settings` or `agent_tags` argument is ignored,
whatever its value — the setting stays as it is and the rest of the call applies as usual; `get_settings` lists only the last three, read-only. Turning
`auto_pull_repositories` on fast-forwards the projects' local branches already behind at once, as turning the switch on
in Settings does, which changes files in the user's repositories. Turning `auto_delete_unresumable_archives` on deletes
nothing at once, and turning it off stops a deletion pass under way, exactly as the switch in Settings does. The call
answers as `get_settings` does. Changing `auto_close_idle_shell_terminals` closes nothing at once; it applies when
a user next explicitly closes the Terminal panel. Changing `resume_sessions_on_start` resumes nothing at once; it is
read when the daemon next starts. Changing `keep_awake` or `keep_awake_when` takes effect at once: on a computer that
can be held awake, the daemon takes or releases its hold on the computer's sleep. On a daemon that updates itself,
turning `daemon_update_check` on checks for an update at once, and changing `daemon_update_channel` withdraws what the
other channel offered and, while the automatic check is on, checks the new channel at once, as the same changes in
Settings do; neither ever downloads or restarts anything.

## When a change takes effect

As for the same change in the UI: sessions already running keep what they were started with. A changed account reaches
sessions opened afterwards, and a changed model, effort or compatibility switch reaches a session's next launch where the
session inherits that value (see `docs/product/model-and-reasoning-effort.md` and
`docs/product/compatibility-switches-in-launch-settings.md`). That holds for the calling hub session too: its own
workspace's model and effort reach it when it is next launched, and its workspace's account only hub sessions opened
afterwards. A changed `project_session_launch` reaches a project session at its next launch, unless its project or the
session sets that value itself. A changed `development`, `squash_before_delivery`, `rebase_before_delivery` or `delivery`,
application-wide or a project's own, is sure to reach only project sessions begun after it (see "When a change reaches a
session" in `docs/product/git-workflow-settings.md`). A changed `revert_gate` reaches running sessions at once (see "The
switch" in `docs/product/revert-gate.md`). A changed `interface_language` reaches sessions as a change made from a
window does (see "The guidance on the user's language" in `docs/product/launching-agents.md`). A changed
`memory_enabled` reaches only sessions launched afterwards, the caller's own next launch included, while whether a
memory tool call is refused follows it at once; turning it off deletes no entry (see "Turning the memory on and off" in
`docs/product/memory.md`). A changed `notify_session_waiting` applies to the next session that starts waiting; a
session already waiting is not notified for that wait. A changed `notify_scheduled_task_failed`, `notify_scheduled_task_condition_not_met` or
`notify_scheduled_task_started` applies from the next run of a scheduled task recorded (see "The notification of a run's
outcome" in `docs/product/scheduled-tasks.md`).

## Refusals

For the special case of `migrate_project`, including the path version check and the possibility that a
successful copy leaves the original in place, see "Moving files and handling failures" in
`docs/product/migrating-projects.md`. For the other settings tools, a refusal returns the reason in prose
and changes no stored settings. Their writes apply over the current settings without checking what the session read.
Such a change still replaces the field in a form a window has open, and a form
based on the old value is refused when it saves (see `docs/product/concurrent-edits.md`). A failed local
project creation may leave parent directories behind (see "Associating a project" in `docs/product/projects.md`).
Besides the refusals above, an argument of the wrong type — a boolean, a list or a text given as something else —
is refused with a reason rather than read as left out. So is a `git_workflow` object, for a project or
application-wide, that holds a key other than the five git workflow settings, a `development` other than `in_place`,
`branch` and `worktree`, or a `delivery` other than `ask`, `merge`, `merge_and_push` and `pull_request`,
so that a misspelt item is not taken for a change that changed nothing.
