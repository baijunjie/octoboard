# Settings in a configuration

Which of Octoboard's settings a configuration document carries, in which of its regions, and what an import does with
them. The document, its regions and the import as a whole are in `docs/product/configuration-export-and-import.md`,
whose terms this doc uses; how the export dialog and the import's review and result present the settings is in
`docs/product/configuration-export-and-import-dialogs.md`.

## Which settings travel

The **application settings** region carries the settings of Settings' **General**, **Appearance**, **Agent
behavior**, **Git**, **Keyboard shortcuts** and **Cleanup** sections (see `docs/product/settings.md`), every setting of them
except General's **Launch at login**, which is the system's own state rather than a setting Octoboard keeps (see
`docs/product/launch-at-login.md`). Each of the six is a **section** of the region, chosen on its own: an export
writes the settings of the sections chosen and nothing of the others, the region standing exactly when at least one
section was chosen, and an import applies the sections it is asked for alone. A document **carries** a section when
it holds any of that section's settings. The sections are named on the wire `general`, `appearance`, `agent_behavior`,
`git`, `keyboard_shortcuts` and `cleanup`. A document names no section, only its keys, so a document saved by a
release that grouped the settings differently is read by its keys alone: each key counts toward the section it belongs
to now, as listed below. The **accounts** region carries every setting of its **Agent
accounts** section: the accounts themselves (see "The accounts" in `docs/product/configuration-export-and-import.md`)
and the settings that apply to all of an agent's accounts or to every agent (see "The agent account settings an export
carries" below). The one setting of those sections left out is an account's sharing of the default configuration (see
"What is not configuration and never travels" in `docs/product/configuration-export-and-import.md`). Nothing of the
Memory section travels — whether Octoboard's memory is on stays a choice of the machine it runs on, and the memory
removed projects left behind is that machine's — though a workspace's memory travels with the workspace (see "What each
workspace carries" in `docs/product/configuration-export-and-import.md`). Nothing of the
Trusted folders, Permissions, Notifications and Updates sections travels — neither the switches for whether a waiting session
and which outcomes of a scheduled task's run raise a notification, though the daemon holds them (see "How the group
switches are held" in `docs/product/notification-settings.md`), nor either form's update channel or automatic update check (see
`docs/product/update-settings.md`) — nor does a choice a client keeps elsewhere, such as a project's
focus mode (see `docs/product/focus-mode.md`) or iOS notification permissions (see
`docs/product/notification-settings.md`). Nor does anything of the Access section, Allow apps to connect over SSH,
Allow browser access and the browser port included, so that no import can open a machine to remote use (see
`docs/product/remote-access-settings.md`), nor the saved remote devices of the desktop application (see "Saved remote
devices" in `docs/product/remote-daemons.md`). The library of skills, plugins and connectors is not a setting either:
its connectors travel in a region of their own and its skills and plugins not at all (see "The connectors" in
`docs/product/configuration-export-and-import.md`).

## The application settings an export carries

Each under its own key, grouped here by section, as Settings groups them. The import review notes each switch, and the
line for turning one on says what then follows, in that setting's own words, as given below. A settings key the
importing Octoboard does not know, such as `reply_in_interface_language` or `sidebar_order_by_status`, is ignored. Every
key is optional: one a document does not carry, absent or `null`, is left as the importing machine has it. The settings
only a client holds are in a document only when a client saved it (see "The settings a client holds" below), and the
language only when the daemon holds one; every other one is in every document whose export chose its section.

**General**

- **Language**, under `interface_language`: the tag of the language the exporting daemon holds, which every window of
  it shows on desktop and web (see "The language the daemon holds" in `docs/product/language.md`). The iOS app keeps
  its own language and app lock in local preferences outside configuration documents.
- **Resume sessions on start** (see that section in `docs/product/general-settings.md`), under `resume_sessions_on_start`. The
  review's line for turning it on says that Octoboard will then resume every interrupted session each time it starts,
  including ones interrupted before it last stopped. A document from a build without the setting has no such key, and
  an import of it leaves this machine's choice as it is.
- **Keep running in the background**, under `run_in_background`, `true` or `false`, carried only by a client that has
  the setting — the desktop application (see "Closing the window" in `docs/product/application-lifecycle.md`).
- **Show menu bar icon**, under `show_menu_bar_icon`, `true` or `false`, carried only by the desktop application (see
  "Hiding the icon" in `docs/product/menu-bar-icon.md`).
- **Prevent sleep** (see that section in `docs/product/general-settings.md`), under `keep_awake`, `true` or `false`, and
  **When to prevent sleep**, under `keep_awake_when`, `always` or `working` (While sessions work). The daemon holds
  both, so they are in every document whose export chose General, whoever asked for it, a browser included. The
  review's line for turning Prevent sleep on says nothing more than that it turns on. A `keep_awake_when` this build
  does not know leaves this machine's choice as it is. An import applies both whether or not the importing daemon's host
  can be held awake: they are stored there all the same (see "Which computers can be held awake" in
  `docs/product/keeping-the-computer-awake.md`).
- **Message composer** (see that section in `docs/product/general-settings.md`), under `session_composer`, `true` or
  `false`, carried by every client that exports, a browser included.
- **Send key** (see that section in `docs/product/general-settings.md`), under `composer_send_key`, `enter` or
  `primary_enter` (⌘ Enter on macOS, Ctrl Enter elsewhere), carried by every client that exports, a browser included; a
  client ignores a value it does not know.
- **Close idle terminals when closing the panel** (see that section in `docs/product/general-settings.md`), under
  `auto_close_idle_shell_terminals`. The review's line for turning it on says that closing the Terminal panel closes
  idle terminals and keeps terminals with running programs.
- **Sorting**, under `session_order`, an object of its three parts, each the id of a choice (see "Choosing the sort" in
  `docs/product/order-of-projects-and-sessions.md`): `sessions`, `status` or `started` (Recently started);
  `active_projects`, `status`, `name` or `used` (Recently used); `inactive_projects`, `name` or `used`. The exporting
  client writes all three, so an import sets the sort exactly; a part left out, or with a value the importing client
  does not know, leaves that part as the client has it.

**Appearance**

- **Theme**, under `appearance`: `light`, `dark` or `system` (see `docs/product/appearance.md`).
- **Accent colour**, under `accent_color`, takes `red`, `orange`, `green`, `blue`, `purple` or `black` (see
  "Accent colour" in `docs/product/appearance.md`). A missing key or an unknown colour name leaves the importing
  client's colour unchanged.
- **Markdown style**, under `markdown_style`: `tailwind`, `github`, `newsprint` or `latex` (see
  `docs/product/markdown-documents.md`).
- **Conversation view font size**, under `terminal_font_size`: the conversation views' font size in whole pixels (see
  `docs/product/terminal-font-size.md`). A number with a fraction is read rounded to the nearest whole pixel; a negative
  number, one too large for the daemon to hold (above 4294967295), or a value that is not a number is read as absent, so
  an import leaves the client's own size as it is. The importing client holds a size outside its range of 10 to 24 to
  that range.
- **Scroll speed**, under `terminal_scroll_speed`: the terminals' scroll speed as a multiplier, `1` for 100% (see
  `docs/product/terminal-scroll-speed.md`). A finite number that is not negative is read as it is; a negative number or
  a value that is not a number is read as absent, so an import leaves the client's own speed as it is. The importing
  client holds the speed to its range of 0.25 to 3, at the nearest step of 0.25. Carried by every client that
  exports, a browser included.

**Agent behavior**

- **Automatically approve session requests** (see "Approving requests automatically" in
  `docs/product/session-requests.md`), under `auto_approve_session_requests`. The review's line for turning it on says
  that a session's request to start a session that reports to the user is then approved without asking first.
- **Automatically approve resume requests** (see the same section), under `auto_approve_resume_requests`. The review's
  line for turning it on says that a session's request to reopen or resume a session, or to resume a conversation in a
  new session, is then approved without asking first.
- **Automatically approve branch claims** (see the same section), under `auto_approve_branch_claims`. The review's line
  for turning it on says that a session's request to claim branches no session is working on is then approved without
  asking first, and that archiving that session cleans them up like its own.
- **Automatically approve skill, plugin and connector changes** (see the same section), under
  `auto_approve_extension_changes`. The review's line for turning it on says that a hub session's request to add or
  remove a marketplace, to install, import, update or delete a skill or plugin, to create, change or delete a
  connector, or to change which sessions get one, is then approved without asking first.
- **Automatically approve account switches** (see the same section), under `auto_approve_account_switches`. The review's
  line for turning it on says that a session's request to switch the account of one of its sessions is then approved
  without asking first.
- **Automatically approve handoffs** (see the same section), under `auto_approve_handoffs`. The review's line for
  turning it on says that a session's request to hand one of its sessions off to another agent is then approved without
  asking first.
- **Automatically approve scheduled task changes** (see the same section), under
  `auto_approve_scheduled_task_changes`. The review's line for turning it on says that a session's request to create,
  change, enable or disable, delete or run a scheduled task is then approved without asking first.
- **Ask in the Questions card** (see that section in `docs/product/agent-behavior-settings.md`), under `ask_questions_as_choices`. The
  review's line for turning it on says that Octoboard then asks sessions started afterwards to put a decision to the
  user as options to pick from in the Questions card.
- **Keep sessions to their own project** (see that section in `docs/product/agent-behavior-settings.md`), under
  `keep_sessions_in_own_project`. The review's line for turning it on says what the switch's own description says while
  it is on: a project session that edits or commits in another project is stopped and asked to hand the work to a
  session of that project, and edits are checked in sessions started afterwards.

**Git**

- **Default clone directory** (see that section in `docs/product/git-settings.md`), under `default_clone_dir`: as `~/`
  followed by its path under the exporting machine's home directory when it lies there, and as the absolute path
  otherwise, as an account's directory is written (see "The accounts" in
  `docs/product/configuration-export-and-import.md`). It is written whatever the choice about project paths.
- **Automatically pull repositories** (see "Automatically pulling repositories" in
  `docs/product/project-git-status.md`), under `auto_pull_repositories`.
- **The application-wide git workflow settings** (see "The five settings" in `docs/product/git-workflow-settings.md`),
  under `git_workflow`, an object holding all five of `development`, `squash_before_delivery`, `rebase_before_delivery`,
  `delivery` and `revert_gate`. A document without `git_workflow`, or with `null` there, leaves all five as the
  importing machine has them; one with an object that leaves out any of the five cannot be read, and the import is
  refused (see "What is refused, and what is reported instead" in
  `docs/product/configuration-export-and-import.md`). Applying the Git section sets all five to the document's values.
  The import review and its result each have one line for all five (see "The import review" in
  `docs/product/configuration-export-and-import-dialogs.md` and "The import result" in
  `docs/product/configuration-import-progress-and-result.md`).

**Keyboard shortcuts**

- **The keyboard shortcuts of the exporting client**, under `keyboard_shortcuts`: only the shortcuts it has changed
  from their defaults, and `{}` when it has changed none. Their form is in "The shortcuts as data" in
  `docs/product/keyboard-shortcuts.md`. A document without them leaves the importing client's shortcuts as they are
  when its settings are applied; one with `{}` puts them back to their defaults.

**Cleanup**

- **Automatically delete archived sessions whose conversation is gone** (see "Deleting archived sessions whose
  conversation is gone" in `docs/product/deleting-sessions.md`), under `auto_delete_unresumable_archives`.

A document whose export did not choose a section carries none of its settings, whichever workspaces it holds. The
daemon builds a section of the keys it holds alone, so a document asked of it with only Appearance, Keyboard shortcuts
or both has an empty application settings region, to which a client adds the settings it holds of them (see "The
settings a client holds" below).

## The agent account settings an export carries

Under `agent_settings` in the accounts region, in every document that has the accounts region, whichever workspaces it
holds:

- **Automatically select an account** (see that section in `docs/product/opening-sessions.md`), under `auto_select_account`.
  The review's line for turning it on says that a new session then uses the account whose weekly limit resets soonest.
- **Automatically switch accounts at the usage limit** (see that section in `docs/product/automatic-account-switch.md`), under
  `auto_switch_on_usage_limit`. The review's line for turning it on says that a session that stops at its account's
  usage limit is then switched to another account with usage left and carries on.
- **Start usage windows automatically** (see that section in `docs/product/starting-usage-windows.md`), under
  `auto_start_quota_windows`. The review's line for turning it on says that a usage window that has not started
  counting is then started with one small request, which counts a little toward the account's usage limits.
- **Provider settings** (see "Provider settings" in `docs/product/per-agent-settings.md`), under `provider_settings`, an
  object keyed by agent, each holding an object keyed by setting id with the user's explicit choice: `true` or `false`
  for a switch, the choice's text for a choice setting. Only the settings their provider declares as carried are in it —
  each setting the provider declares exportable, including permission approval, compatibility switches, the models
  another agent's agents run on and Claude Code's Simple shell commands,
  `{"claude": {"approval_mode": "bypass", "codex_compatibility": true, "simple_shell_commands": true},
  "codex": {"claude_compatibility": true, "agent_model_haiku": "luna"}}` say — and of those only the ones the user made a choice for: a setting never chosen for is absent, so on the importing
  machine it keeps following that machine's default — an unset switch there is off, an unset model for another agent's
  agents is its default, an unset Permission approval leaves native configuration and resume behavior to the agent — and
  an agent with nothing carried is absent, an export where no choice was made carrying `{}`. An entry naming an agent or
  a setting this build does not declare as carried, or a value the setting does not take, is skipped rather than refused
  (a model family of OpenCode's is taken whether or not an account here offers it), in the inspection as in the apply,
  so a hand-edited document cannot set a provider setting the build does not carry.
- **Agent tags** (see "Agent tags" in `docs/product/per-agent-settings.md`), under `agent_tags`, an object keyed by
  agent (`claude`, `codex`, `grok`) holding each agent's tags as a list. It carries every agent that has tags, a removed
  agent's included; an agent without tags is absent, and an export where no agent has tags carries `{}`. An agent this
  build does not know is skipped rather than refused.

## The settings a client holds

The exporting window or tab adds its own settings to the document for the sections chosen (see "Which settings" in
`docs/product/settings-the-client-keeps.md`). Desktop and browser clients carry Appearance, Keyboard shortcuts and
General's sorting, message composer and send key. The iOS app neither exports nor imports a configuration, so none of
its settings is in a document and no import changes them. Where available, the export also adds the desktop
application's choices for keeping running in the background and showing the menu bar icon to General. The daemon
neither builds nor applies these settings.
A document requested directly from the daemon therefore has none of them. A remote window of the desktop application has neither keeping running in the background nor showing
the menu bar icon, which are the main window's (see "The remote window" in `docs/product/remote-daemons.md`). The
language and Prevent sleep with When to prevent sleep are not among them: they are the daemon's, which builds them into
the document and applies them on import.

On import they are applied by the client that runs the import — the window or tab it is run in — to itself alone, and only once the daemon reports the
application settings applied, from what the daemon passes back as applied — the keys of the sections applied alone, as
the document had them but for the conversation view font size, which comes back rounded as described above; when the
settings could not be applied, neither are these. Other clients — another browser, or the desktop app — keep their own,
and so do the desktop application's other windows: an import in a remote daemon's window leaves the main window's as
they are.
A value the importing client does not know, or a setting its platform does not have (keeping running in the background
or showing the menu bar icon, in a browser), is ignored and leaves the client's own as it is.

## Application settings are left alone unless they are asked for

A document's application settings are applied **only when the import is explicitly asked to apply them**, section by
section, and are not applied by default, since applying them changes how the daemon's host behaves rather than only adding to what it
holds: automatically pulling repositories makes the daemon fast-forward the user's own repositories by itself,
automatically deleting archived sessions makes it delete sessions by itself, resuming sessions on start makes it
relaunch agents by itself whenever it starts, the seven automatic approvals let agents'
requests, claims on branches, skill and plugin changes, account switches, handoffs and scheduled task changes through without asking the user, asking questions as
choices changes what sessions are told at launch, and the default clone directory decides where later clones go. The inspection says both
what the document sets and what is set now — for a setting of the daemon's the document does not carry, what is set now
in both places, so it reads as no change — and which sections the document carries, so what applying would change can
be shown before anything is done. Only the sections asked for are applied, and only their settings: those of the other
sections are neither applied nor passed back. Asking to apply a section the document does not carry is refused, naming
the section, rather than quietly ignored, so a request never does less than it was told to.

The default clone directory, when the Git section is applied, is applied first, before anything is created (see "The
default clone directory on import" below); the rest of the settings of the sections asked for are applied last, after the workspaces and projects, through the same path as a change
made in Settings, and the result of the import reports what was applied. So:

- an import that turns automatic pulling on runs the same immediate fast-forward pass turning it on by hand does (see
  "Turning the switch on" in `docs/product/project-git-status.md`);
- one that turns the automatic deletion on deletes nothing until the next scheduled check, as the switch does;
- one that turns resuming sessions on start on or off resumes nothing at once; it is read when the daemon next starts;
- one that changes closing idle terminals with the panel closes nothing at once and applies to later panel closes;
- one that turns an automatic approval on or off changes no request already waiting;
- one that turns asking questions as choices on or off changes no session already running;
- one that changes the language sets the language the daemon holds, when this build offers the document's language,
  and every open window of that daemon switches to it (see "The language the daemon holds" in
  `docs/product/language.md`); a language it does not offer is skipped, and the rest of the settings still apply. A
  document of version 3 or earlier that carries `zh-Hans` or `zh-Hant` has it renamed to `zh-CN` or `zh-TW` as it is
  read (see "Versions" in `docs/product/configuration-export-and-import.md`), so that language is applied.

### The default clone directory on import

The inspection gives the document's default clone directory as it comes to on the daemon's host (`~/` expanded) beside
the host's own. One that is neither absolute nor starts with `~/` is left out of the import rather than refusing the
settings, and so is one that is absolute in the other operating system's style (see "A path written on another operating
system" under "Where an imported project goes" in `docs/product/configuration-export-and-import.md`), which names
nothing on the daemon's host; the inspection says when that is why, and the host's own directory stays. The document's
directory is applied only with the Git section, and an import that applies that section can be told to **keep the
host's own** instead; then the document's is not applied, and everything else of the sections asked for is.

Applied, the document's directory is written **before any account, workspace or project is created**, so a project the
same import places under the default clone directory or clones (see "Where an imported project goes" in
`docs/product/configuration-export-and-import.md`) goes under the directory in effect after that choice. The inspection
therefore answers each project's offers under both directories, so the review can follow the choice. A directory that
cannot be written is a failure of the application settings as a whole: the rest of them are not applied. Once written,
it stays written when the rest of the settings then cannot be applied, and the result says it was set.

### The keyboard shortcuts on import

The keyboard shortcuts are applied when the Keyboard shortcuts section is, by the client that runs the import as the
other settings it holds are (see "The settings a client holds" above). They **replace** that client's shortcuts: every
command the document does not name goes back to its default. The document's shortcuts are judged as one set, under the
same rules as a shortcut the user records, and an entry that cannot be used on the importing client is dropped and
counted (see "The shortcuts as data" in `docs/product/keyboard-shortcuts.md`).

## The agent account settings are applied with the accounts

The agent account settings are applied **whenever the accounts are imported**, whatever the import says about the
application settings, and right after the accounts — after the agents are added and the accounts created, before any
workspace is (see "Importing accounts" in `docs/product/configuration-export-and-import.md`) — through the same path as a
change made in Settings. The inspection says what the document sets and what is set now, for the provider settings the
value in effect here of every setting a document can carry (`null` for a choice setting without a default left unset),
so what applying would change can be shown first. Applying records each provider choice the document carries as the
importing machine's own, setting by setting, and leaves a setting it does not carry as it is; it replaces the tags of
each agent the document lists with the document's, normalised as the Tags row's are, and leaves an agent it does not
list as it is. Where the import takes only some of the document's agents (see "Importing accounts" in
`docs/product/configuration-export-and-import.md`), the provider settings and tags of the others are not applied; the
three switches are applied whichever agents are taken.

- An import that turns automatic account selection on or off changes no session already open.
- One that turns automatic switching at the usage limit on or off changes no session.
- One that turns the starting of usage windows on looks over the quota readings already held at once (see "When an
  account is kicked" in `docs/product/starting-usage-windows.md`).
- One that changes an agent's Claude compatibility, Codex compatibility, models for another agent's agents, Simple shell
  commands or Permission approval changes no session already running; the value is read when a session next starts or
  resumes. A Permission approval of **Bypass permissions**, **Full access** or **Always-approve** is applied without the
  separate confirmation the Permission approval row asks for (see "Approval modes" in
  `docs/product/per-agent-settings.md`); the review names the choice before anything is done.

Agent account settings that could not be applied are reported in the accounts' result, and the import stands. A
document of the first version carried these settings among its application settings; reading it moves them to its
accounts region, so they too are applied with the accounts (see "Versions" in
`docs/product/configuration-export-and-import.md`).
