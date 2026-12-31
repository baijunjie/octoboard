# Projects

A **project** is a directory on a host, associated with one workspace (see `docs/product/workspaces.md`). A project is
associated either by the user or by its hub session. Most of a project's settings can be changed by its hub
session as well as by the user (see `docs/product/agent-settings-tools.md`). Sessions that run inside projects are
described in `docs/product/sessions.md`, and carrying projects to another machine with their workspaces in
`docs/product/configuration-export-and-import.md`.

A project carries a name, an optional description (see "The project's description" below), the directory it points at,
an optional default agent, how it was associated, the remote URL of the repository it points at (see "The project's
remote URL" below), whether the user has pinned it (see "Order of projects and sessions" in
`docs/product/order-of-projects-and-sessions.md`), any number of tags (see `docs/product/project-tags.md`), and — one
set per agent — what it says about the account its sessions run under and an optional model, reasoning effort and
compatibility switches for them (see "The project's account, model and reasoning effort" below), and its own git workflow settings, each
following the application-wide value until the project holds one of its own (see "A project's own git workflow
settings" in `docs/product/git-workflow-settings.md`). Every project is bound to a host (see "Hosts" below).

A project also carries whether the user has given Octoboard permission to press any agent's trust confirmation for
its directory without asking. A project starts without that permission, including one the hub session associates;
it is given only by "Trust and continue" in the dialog Octoboard shows when a session of the project stops on its
agent's trust confirmation, and it is not part of the project's editable fields. Separately from any project, the user
can trust a whole folder, which covers every project under it — including any associated there later, by the user or
by the hub session — without giving any of them that permission; a trusted folder is not stored with a project, so
editing or removing a project does not affect it (see "Trusted folders" in `docs/product/folder-trust.md`). The rules
are in "The trust permission" in `docs/product/folder-trust.md`.

## Associating a project

There are three sources:

| Source | Input | Result |
|---|---|---|
| A single directory | a path | That one directory becomes a project. An existing directory is associated as it is, including one that is not a git repository. A missing directory is created, with any missing parents, and initialized as an empty git repository when submitted. |
| A parent directory | a path | The path must be an existing directory. Every git repository **directly beneath** it becomes its own project, including directories whose names begin with a dot; a directory counts as one by the rule in "What one check does" in `docs/product/project-git-status.md`. Only one level down is scanned; a checkout nested deeper belongs to the repository above it. Associating nothing is an error: if no git repository is found directly beneath the path, the request is refused and names the directory. |
| A git repository URL | a repository URL plus a parent directory | The repository, from any git remote and not only GitHub, is cloned into a new directory beneath the parent, and the clone is then associated. The parent directory is filled in with the default clone directory (see below), which can be changed in the form or left blank to use that directory anyway. |

For a single directory, the form asks the daemon about the path as soon as it is entered or picked (after a short pause
when typed): an existing directory's agent is read and preselected in the Default agent field, which stays changeable;
a missing directory has no detected agent and follows the workspace's default. See "The project's default agent". This
check only reads the path: entering it, checking it, or cancelling the form creates nothing. While the answer for the
current path is outstanding the form says it is checking, and the fields below the path (name, description, tags,
default agent) and the submit button
are disabled. An answer that finds the path itself wrong — it, or an existing ancestor, is not a directory — is the path
field's own error: it is said under the field, which is marked invalid, as soon as the answer arrives, without waiting
for a submit, and keeps them disabled. Any other failure of the check, one that says nothing about the path because the
check could not run, is shown in an alert directly under the path field instead and keeps them disabled too; a path
or its nearest existing ancestor that cannot be read — Octoboard is not allowed to, or the system fails to say what is
there — is such a failure. A dangling symbolic link or a symbolic-link loop is a failure too, not an absent directory
that can be created. Only the latest path's answer counts, and a changed path is read again and its result preselected
anew.

Once the check confirms that the current single-directory path is missing, a description under Directory says that
an empty project will be created there. It appears only for that successful check of a missing path: changing the path
removes it immediately, with the checking description shown while the new check runs; an existing directory, a failed
check, another association source or editing a project shows no creation description.

Submitting a missing single directory initializes a repository without template files, project files or an initial
commit. Existing directories are never initialized by this association. If creation or initialization fails, no project
is associated; any parent directories already created may remain. A failed git initialization leaves the target
directory absent, so submitting again retries initialization. Initializing needs the user's `git`: when it cannot be
found, the submit is refused with `binary_not_found` before anything is created, in an error alert saying that Git is
not installed or not on `PATH`, with the remedy to install it and **Download Git** (see "Recovery and unexpected errors"
in `docs/product/error-alerts.md`), the form staying open behind it. Submitting again once Git is installed looks for
it again (see "Where `git` is found" in `docs/product/project-git-status.md`). Configuration import still requires an existing directory
when associating a local project (see "Where an imported project goes" in
`docs/product/configuration-export-and-import.md`).

For a git URL, the form first checks the repository: once the URL stops changing, the daemon fetches the remote's tip
commit without file contents or history into a scratch directory, which proves the remote can be read with the user's
credentials and shows its top-level names. Every field below the URL (clone into, name, description, tags, default
agent) and the submit button stay disabled until that check has succeeded for the URL as it stands, an empty one
included; while it runs the form says it is checking, and a failure is shown in an alert directly under the URL field,
saying the repository could not be read with git's own reason behind Details, and keeps them disabled. That alert has
**Try again** where trying again can help, an unreachable repository and a missing Git among them: it checks the URL
as it stands again at once, the alert staying, its Try again busy, until the answer replaces it, and a check that fails
again in the same words is announced again. Unlike the checks made as the URL is typed, this one is a person's request,
so it finds a Git installed since (see "Where `git` is found" in `docs/product/project-git-status.md`). When it
succeeds, the alert goes and keyboard focus that was in it goes back to the URL field. A missing Git's alert also offers
**Download Git** before Try again (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`). The path
field's alert has no Try again: changing the path checks it again. Both alerts are
titled that the location could not be checked, with the failure under the title. Neither the path field's error nor
either alert opens an error alert (see "Errors under a field" and "Failures shown on the screen" in
`docs/product/error-alerts.md`). A success enables them and preselects the detected agent. The check is bounded by a
timeout, and its scratch directory is removed when it ends.

A path may be entered by hand or picked with the directory picker. A leading `~` is expanded to the home directory
of the host the daemon runs on. The path must then be absolute: a relative path is refused, for every source. It is
recorded lexically normalised — `.` components dropped, each `..` folded into the component before it, no trailing
slash — without resolving symbolic links, so a path through a link is kept as written. Whether a trusted folder covers
the project is decided by where the recorded path really leads on disk, not by its text (see "Trusted folders" in
`docs/product/folder-trust.md`).

The hub session can associate a project itself, from the same three sources and under all the
rules in this section, and a stricter one for a repository URL it clones (see "Adding a project with its settings" in
`docs/product/agent-settings-tools.md`).

The **default clone directory** is where a clone lands when no parent directory is named. It is `~/Projects` (expanded
to the home directory) until the user sets one in Settings' Git section (see "Default clone directory" in
`docs/product/git-settings.md`), and follows the same path rules as any other path here. The form starts its "Clone into"
field with it, and the hub session's `add_project` falls back to it when it gives no `path` for a clone; a path is
still required for the other two sources. The form keeps the local directory and clone parent directory separately:
changing sources and returning retains each entered value. The directory is created if it does not exist.

For a git association:

- The target directory name is taken from the URL's last segment with any `.git` suffix removed. Both
  `https://host/owner/repo(.git)` and `git@host:owner/repo(.git)` are understood.
- If that directory already exists, the request is refused rather than cloning into or over it.
- The clone runs with the user's own shell environment, so it uses the `git` on the user's `PATH` and their git
  configuration and credentials. That environment is filtered as a git status check's is (see "The environment a check
  runs `git` in" in `docs/product/project-git-status.md`): a `GIT_*` variable exported in the user's shell that would
  point git at another repository, set configuration items outright or turn TLS certificate verification off does not
  reach the clone, nor the form's check of a git URL. Capturing that environment is bounded the same way a session
  launch's is, and a capture that does not complete refuses the clone (see "The launch environment" in
  `docs/product/launching-agents.md`). A `git` that cannot be found refuses the clone with `binary_not_found` before
  anything is cloned, as for initializing a single directory (above); the clone looks for it again in a fresh capture
  first, while the form's check of the URL, made as it is typed, uses the capture Octoboard already holds, and only its
  **Try again** (above) looks again in a fresh one (see "Where `git` is found" in `docs/product/project-git-status.md`).
- A clone can take minutes; other state updates keep flowing while it runs. A clone still running after **30
  minutes** is stopped and fails, and the directory it had begun is removed, so the same clone can be requested again.

The form's collapsed **Advanced** section (see "The project's account, model and reasoning effort" below) also holds,
under its **Git workflow** group, the new project's own git workflow settings, each following the application-wide value
unless a value is picked for it (see "Reading and changing them" in `docs/product/git-workflow-settings.md`).

A directory that is already associated with the same workspace is skipped rather than associated twice. Associating a
parent directory again after new repositories have appeared beneath it therefore adds only the new ones. If every
directory found is already associated, the request is refused and says so. This holds for every way a project is
associated: a single directory, a parent directory, a clone, and an import.

"Already associated" means the same directory on the file system, however its path is written: a path through a
symbolic link and the path it leads to, or two spellings that differ only in letter case on a file system that does
not tell case apart, name one directory (compared by device and inode). A path with nothing at it, one that cannot be
read, or one on a file system that reports no usable inode is compared by its lexically normalised form instead, and
two paths of the same normalised form always count as the same directory. Looking at the workspace's existing projects
on the file system is bounded at **10 seconds** a request, so a project on a mount that does not answer cannot hold the
request; past that, the request compares those projects by their normalised paths alone, and so does every later
request for the same workspace until that look has finished. The new project's path is recorded as
given (see above), not as the directory it leads to. Two entries beneath one parent directory that are the same
directory, such as a repository and a symbolic link to it, become one project, under the entry whose name sorts first
(byte by byte).

## Project names

A name can be given only when a single project is being associated — a single directory, a git URL, or a parent
directory beneath which exactly one git repository is found; it then overrides the derived name. A blank name counts as
none given. Otherwise, and for every project a parent-directory association produces when it finds more than one
repository, the name is the directory's own name.

In a new project's dialog, the empty Name field previews the name derived from the current directory or repository
URL. For a directory, the preview follows the host's home expansion and lexical path normalization, including the
filesystem root; for a repository, it follows the clone's directory name. If a usable name cannot yet be derived, it
identifies the directory or repository name as the default instead. Changing the source, path or URL updates the hint
without replacing a name the user has typed. The hint never fills the field: submitting it empty still asks for the
derived name. An existing project's Name is required and asks for a project name when cleared.

An explicit name is trimmed and limited to 100 characters, counted as Unicode scalar values: a Chinese character or
an ordinary emoji counts as one; a sequence of several code points counts as several. Directory-derived names keep
their full length. Text ignored for a parent-directory association that finds several repositories is not checked.

The project dialog has a Name field when associating a single directory or a git URL, and hides it while the source is
a parent directory: a parent-directory association made from the dialog gives no name, so every project it creates is
named after its directory. Only the hub session can give a name to a parent-directory association (see "Adding a
project with its settings" in `docs/product/agent-settings-tools.md`), and it applies under the rule above.

## The project's description

A project may carry a description: free text, over multiple lines, saying what the project is for. It is stored trimmed
and limited to 2,000 characters, counted as for names in "Project names" above; a blank one means the project has none.
A project starts with none unless its association gives one.

The project dialog shows it as the **Description** field right after the name, both when associating and when editing a
project, with a placeholder asking for the project's purpose and a note explaining that agent sessions read it.
While the dialog keeps the fields below the path or URL disabled (see "Associating a
project" above), it is disabled too.

A description belongs to one project, so it applies under the same rule as a name (see "Project names" above): the
dialog hides the field while the source is a parent directory, as it hides the Name field, and a parent-directory
association that finds more than one repository stores none on any of them, whatever was given.

Agent sessions read it only as data, from the project's settings that the MCP tools return (see "A project's settings"
in `docs/product/agent-settings-tools.md`): the hub session for every project of its workspace, a project session for
its own project. Octoboard writes it into no instruction file and into no text a session is launched or messaged with.

## The project's default agent

A project may carry its own default agent, or leave it unset to follow its workspace's default agent for project sessions
(see `docs/product/workspaces.md`). The selection order for a new session is in "Which agent a session uses" in
`docs/product/opening-sessions.md`. A default agent this build does not support, stored by a build that did, is read as
in "Data of an agent this build does not support" in `docs/product/supported-agents.md`.

The project dialog, both when associating and when editing a project, offers "unset" as a "Same as workspace" choice
listed first and preselected for a new project (a parent directory preselects "Detect from files" instead); a badge
after it names the agent the workspace's default for project sessions currently resolves to — the workspace's default for
hub sessions while the one for project sessions is unset — with that agent's icon shown dimmed, or it is a bare
"Same as workspace" when the workspace is not known. Choosing a specific agent stores it as the project's own default. The
agents listed follow "Which agents the agent pickers list" in `docs/product/workspaces.md`.

Associating a project with no default agent given looks at the directory's top level once and stores the agent it is set
up for as the project's own default, shown and editable in Project settings like any chosen one. For a single directory
or a git URL the form has already done this before submitting and shows the result preselected in the field (a choice
made by hand stays only until the path or URL changes, which reads it again); "Same as workspace" chosen after that means
none, and the project follows the workspace's default for project sessions. For a parent directory there is no pre-read,
and the field offers one more choice, "Detect from files", listed first and selected on arriving at that source (and
given up when the source changes): each repository found is detected on its own at association, and one that cannot be
decided follows the workspace's default for project sessions. "Same as workspace" keeps its meaning of following that
default with no detection, and choosing an agent applies it to every repository found. For this source a line under the
field says that an agent chosen here applies to every repository, and a "?" beside the field's label explains the detect
choice: what it looks for in each repository — the file and folder names each agent is detected by, as the daemon serves
them, each name once and in the agents' order (see "The agents and their order" in `docs/product/supported-agents.md`),
which today reads `CLAUDE.md`, `.claude`, `.codex`, `AGENTS.md`, `.agents` and `.grok` — and that a repository it cannot
decide on inherits from the workspace. The same rules apply to what is read: `CLAUDE.md` or `.claude` means Claude Code,
`.codex` means Codex, and `.grok` means Grok Build; `AGENTS.md` or `.agents` mean Codex too, but only when `.grok` is
absent, since Grok Build reads them as well. When no marker is found, or markers of more than one agent are (a directory
with both `CLAUDE.md` and `AGENTS.md`, say), nothing is stored and the project keeps following the workspace's default for
project sessions. Nothing is stored either when the detected agent is known not to be on the login shell's `PATH`. A
default chosen by the user is never replaced by detection, and this holds for every association source and for projects
the hub session associates, which always detect when they give none.

## The project's account, model and reasoning effort

Besides its default agent, a project may carry **per agent** its own account, its own model and reasoning effort and
its own compatibility switches for the sessions opened under it. All of them are kept one set per agent, because an
account belongs to one agent and model names, effort levels and switches are each agent's own, and a session reads only
the set of its own agent.

- **The account** has three states: **inheriting the workspace's reference** for that agent, which is the state a new
  project is in; **the agent's default account** — pinning nothing, the state described in "Agent config directories" in
  `docs/product/workspaces.md` — which is a choice of its own here, available even where the workspace names an account; or
  a **named account** of that agent. The last two take the place of the workspace's for sessions of that agent opened
  under the project afterwards. The order a session resolves its account in, and which sessions reach the project's
  setting at all, are in "Which account a session uses" in `docs/product/opening-sessions.md`, and what an account is in
  "Agent config directories" in `docs/product/workspaces.md`. Removing an account in Settings puts every project that
  named it back to inheriting its workspace's reference, and leaves a project on the agent's default account as it is.
- **The model and the reasoning effort**, each left unset, fall back separately to the workspace's project session
  value for that agent, else to the agent's own default; the workspace's hub session values never apply. See
  `docs/product/model-and-reasoning-effort.md`.
- **The compatibility switches** of that agent, each following until the project holds On or Off for it, fall back
  separately to the workspace's project session value, else to the agent-level value. See
  `docs/product/compatibility-switches-in-launch-settings.md`.

The project dialog, both when associating and when editing a project, joins the account picker to the **Default agent**
field as a single field, the way the session dialog joins its Agent field to one, and holds the same collapsed
**Advanced** section. Each agent has a tab for its model, effort and compatibility switches. The tab follows the
default agent until the user picks a tab. Switching tabs leaves the default agent and account picker unchanged.
Each tab lists models for the account that agent would use. Saving applies edits across all tabs.
The **Git workflow** group below the frame applies to the whole project (see
"Reading and changing them" in `docs/product/git-workflow-settings.md`).

The account picker lists, in this order, the inherited entry, "Same as workspace", with a badge
naming the account the workspace resolves to for that agent (the agent's default account when the workspace pins none); the
agent's default account, named as it is everywhere else; and then that agent's own accounts. It is offered only when
that agent has an account of its own. A project whose named account is no longer stored shows the inherited entry, and
keeps what it has stored until another entry is picked. A turned-off account — the default account or one of the agent's
own (see "Turning an account off" in `docs/product/agent-accounts.md`) — is left out of the picker, except the one the
project named when the dialog opened and the one picked in it now: as in the workspace dialog, since a project's account
is a lasting preference, that one stays listed and pickable, with a short note "Disabled" under its name and, as its
description for assistive technology, that sessions cannot open on it until it is turned back on. "Same as workspace"
carries no such mark, its badge naming the workspace's account as usual. A project that names a turned-off account keeps
it; the sessions that would run on it are refused until then.

While a new project on a **parent directory** is set to "Detect from files" the account picker is not shown and the
Advanced section holds the Git workflow group alone, since no agent is settled — each repository found is detected on
its own — and any account, model, effort or switch set before the source changed is not stored. The Advanced section stays open
or closed as it was when the Default agent field or the source changes.

A project the hub session associates takes the accounts, models, efforts and switches its call gives, and otherwise
inherits its workspace's account for every agent, leaves every model and effort unset and follows for every switch. A parent-directory association gives
every project it creates the same values the form, or the call, was filled in with.

A changed account applies to sessions opened afterwards; a changed model, effort or switch reaches a project session's
next launch only when that value is inherited (see `docs/product/model-and-reasoning-effort.md`). Sessions already
running are unaffected by any of them.

## The project's remote URL

A project records the git remote URL of the repository its directory holds, for **every** source, not only for one
associated from a URL. It is Octoboard's own record of where that repository came from; the user types it only as the
input of a git association, it appears in no project form, and it is not among the fields a project's settings can
change.

**What is recorded.** The URL as the repository's own configuration writes it, before any rewrite the machine's git
configuration would apply to it, since such a rewrite is a setting of the machine and not of the repository. The
remotes are read across git's whole configuration — system, global, local and worktree — the same set `git remote`
and `git fetch` see, so a remote that only the user's global configuration defines is found here as well.

**Which remote.** `origin`'s URL; failing that, the URL of the remote the current branch's upstream belongs to;
failing that, the first remote the configuration lists (system before global before local before worktree).
`origin` comes first so that the recorded value says where the working tree came from and does not move as the user
switches branches. The last fallback has a
rare consequence: a repository with no `origin`, whose current branch has no upstream, and which has a remote of its
own while the user's global configuration also defines one, records the global one's URL.

**No URL is a normal state.** A directory that is not a git repository, and a repository with no remote configured,
have no recorded URL, and neither is an error — the project is associated and its git status checked the same way. A
read that cannot be made during a routine refresh leaves the stored value alone. Failure to read the URL
never refuses an association.

**When it is read.** Associating a project reads it from the directory — for a single directory, and for each
repository a parent directory yields. A git association instead keeps the URL the request was given to clone from, and
takes the configured one at the next read. Afterwards Octoboard maintains the value itself: every project's directory
is re-read once when the daemon starts, and each git status check of a project records what it reads (see "What one
check does" in `docs/product/project-git-status.md`). So a repository whose remote the user changes outside Octoboard
— `git remote set-url`, a renamed or moved repository — is followed, and a corrected value reaches every open window
at once, as any other change to a project does.

**When the project changes directory.** A path update reads the target repository's URL. A file move reads
the URL from the project being moved. If this read gives no URL, the migrated project has none recorded.
See "After a path change" in `docs/product/migrating-projects.md`.

**When it is kept and when it is cleared on refresh.** A directory that cannot be seen — missing, on a volume that is not
mounted, or replaced by something that is not a directory — keeps the recorded URL, since none of that says the
repository stopped being one. It is cleared only when the directory is there and is no longer a git repository, or is
a repository with no remote left.

## Editing a project

Open **Project settings** to edit the name, description, default agent, account, model, reasoning
effort, compatibility switches, tags and the project's own git workflow settings. Rename also changes the name.
Pinning the project and migrating its directory have their own menu actions (see "Project rows" in
`docs/product/sidebar-project-rows.md`). The description field follows the name, and
the tags field sits between the description and the default agent: typing in it offers the tags already in use that the
project lacks, in a list that opens below the field and stays open after a pick so several can be added in a row, and
Enter adds what was typed as a tag, or the highlighted suggestion if there is one; leaving the field adds it too. The
tags the project carries show inside the field, ahead of the text input, and wrap onto more lines as they grow, the
field growing with them. Each is a picked tag (see "Picked tags" in `docs/product/project-tags.md`), and removing one,
with its remove button or with Backspace or Delete while it has focus, puts the focus in the text input. Backspace in
the empty text input removes the last tag, one per key press (holding it down does not keep removing). Clicking the
field's empty area puts the focus in the text input. The same field is in the dialog that associates a project, and the
tags chosen there go on every project that association creates. The association source stays fixed.
To change the directory and keep the project's sessions, choose **Migrate directory** in the project menu
(see "Migrating a project directory" in `docs/product/migrating-projects.md`). Saving Project settings leaves
the remote URL alone. Octoboard reads it from the repository (see "The project's remote URL" above).

The name cannot be cleared: saving an empty name is rejected. The description can be emptied, which leaves the project
with none. New or changed text follows the limits in "Project names" and "The project's description" above, counted
after trimming. The name and description fields, including Rename, show the current count and limit from 90% of the
limit onward. Submitting overlong text shows an error at the field, keeps the input and its counter, and saves nothing;
text is never truncated.

An existing overlong name or description can be left unchanged while other settings are edited. Resubmitting the same
text after trimming is also accepted and preserves its stored text, including any surrounding whitespace; changing it
requires meeting the limit. Configuration import also preserves overlong values (see "What each project carries" in
`docs/product/configuration-export-and-import.md`).

The default agent can be cleared, which puts the project
back to following the workspace's default for project sessions; the account can be put on any of its three states,
inheriting the workspace's reference among them, and the model and the effort back to unset.

Saving the project dialog sends only the fields the user changed, and a field changed elsewhere while it is open shows
the current value (see "A form while its record changes elsewhere" in `docs/product/concurrent-edits.md`).

The hub session can change the same project settings in its workspace (see "Changing a project: `update_project`" in
`docs/product/agent-settings-tools.md`), its own git workflow settings included. How the project dialog offers those
is in "Reading and changing them" in `docs/product/git-workflow-settings.md`.

## Browsing directories

**Browse** beside a directory field — the project dialog's directory or parent directory, a migration's target directory,
an account's directory, a
configuration import's Another directory field, and Settings' **Default clone directory** — opens a directory picker on the
path the field holds, without its surrounding spaces, when that path is absolute, is `~` or starts with `~/`; on an
empty field or anything else, such as a relative path, it opens on the home directory.

**The desktop application connected to a local daemon uses the system's directory picker** when it is available. The
picker is modal to the application window; browsing and keyboard interaction follow the operating system's controls.
`~` is expanded to the home directory before opening it. A starting path that does not exist opens at its nearest
existing ancestor instead; a `~/` path goes no higher than the home directory. The selected directory fills the field
as an absolute path. Cancelling leaves the field unchanged. Browse cannot open another picker while one is already
open. A failure to open or complete the picker opens the error alert titled
"Could not open the directory" (see "The error alert" in `docs/product/error-alerts.md`).

**A browser, a remote daemon connection, or a client without a system directory picker uses the application's directory
browser.** An unconfirmed daemon location also uses this browser, so Browse always selects from the host the projects
live on. It lists directories only — a project is a directory — including entries whose name begins with a dot. Each
entry is flagged with whether it is a git repository. Entries are sorted case-insensitively by name.

In the browser, the listed directory's subdirectories are one list, with a parent-directory entry at its top except at
the filesystem root — muted, marked with an up-arrow icon and labelled as the parent directory, which is also what it is
announced as to assistive technology — each directory marked with a folder icon, and a "git" badge at the end of each
entry that is a git repository. Under each directory's name its path is shown in small muted text, the host's home
directory written as `~` (as in "How paths are shown" in `docs/product/settings.md`, so not on a Windows host), cut
from its start when too long so the directory's own name stays visible; the full path is
its tooltip while it is cut or written with `~`. A directory is announced to assistive technology by its name, with
"git" for a repository, and its path as its description. While the entries scroll, the parent-directory entry stays
pinned at the top of the list. Clicking an entry, or pressing Enter on it, lists that directory. The list is a single
Tab stop: the arrow keys, Home and End move between its entries. A directory with no subdirectories shows an entry
saying so, in the compact empty-state row (see "The compact row" in `docs/product/empty-states.md`), which does nothing
and is skipped by the arrow keys. When the browser is opened on a path that does not exist (such as a default clone
directory not created yet), it lists the nearest ancestor that does exist instead (a `~/` path goes no higher than the
home directory), so there is always somewhere to navigate from; any other failure, including a path that cannot be
looked at because Octoboard is not allowed to, is reported as described next.

A listing can be held up (a volume's access prompt left unanswered) and answer after one asked for later. Only the
newest answer is taken: an older listing, or the failure of the listing made as the browser opens, that arrives after a
newer listing has been shown is dropped. A navigation that failed changes nothing, so an older listing arriving after it
is still shown. Once a listing is shown, the path field takes the directory it resolved to (`~` becoming the home
directory) only when it is the newest navigation asked for; otherwise the field keeps what it holds, such as the path
the user typed. The directory can be selected only while the path field names the directory listed.

A listing can fail, and that is a normal path rather than an edge case: a packaged application is granted file access
per volume by macOS, and the user may decline the prompt or leave it unanswered. The reason names the path and, where
the daemon runs on macOS, gives the hint that per-volume access has to be granted; where it runs on another system, it
says instead that the daemon reads folders with the permissions of the user account it runs as, and asks to check that
that account can read it. The same holds for every report that a directory could not be read
(`directory_unreadable`), and a directory the daemon cannot reach (`directory_unreachable`) mentions the per-volume
access prompt only where the daemon runs on macOS. Where the failure is shown depends on who asked for the listing:

- **The listing made as the browser opens**, when it fails, leaves the browser with nothing to show, so the failure is
  shown in the browser itself, in an alert under the path field saying the directory could not be listed, with the
  reason and **Try again**, which asks for the same directory again; it opens no error alert. The alert goes once a
  listing succeeds.
- **A navigation the user starts** — **Go**, **Try again**, opening an entry or the parent-directory entry — that
  fails opens the error alert titled "Could not open the directory" (see "The error alert" in
  `docs/product/error-alerts.md`), whether a listing stands or
  not, and even when a newer listing has been shown since; the browser stays as it was: it keeps the listing it had, so it can be navigated from as before, or, with
  none yet, the alert of the listing made as it opened.

The same failure can surface when a session is opened: a project directory the daemon cannot reach is reported as such
rather than silently starting the agent somewhere else.

## Hosts

Every project and every session is bound to a host. Only one host exists, the local machine, listed as
"This machine". Hosts cannot be added or edited.
