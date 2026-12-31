# Octoboard's memory

Octoboard keeps a memory of its own for sessions: entries that one session saves and later sessions read, whatever
their agent or account. The daemon keeps the entries in its database (see `docs/product/files-octoboard-owns.md`), never
in files of the user's or the agents'. There are two kinds:

- **Workspace memory**: one per workspace, read and written by every hub session of that workspace.
- **Project memory**: one per place a project is at, read and written by every project session there, coordinators and
  workers alike (see "Project memory" below).

Sessions read and write their memory with four tools of Octoboard's MCP server (see "The memory tools" below), and each
session starts with an index of it (see "The index a session starts with" below). The user reads and corrects the
entries in the memory dialog (see "The memory dialog" below). A session saves without asking anyone; the user manages
what was saved afterwards. Everything is read from the daemon, so a remote window and a browser have all of it as the
local window does.

## Turning the memory on and off

The memory is turned on and off by one application setting, **Let sessions share the app's memory** in Settings'
Memory section (`memory_enabled` to the daemon and to the settings tools), **off by default**.

- **While it is off**, sessions behave as if the memory did not exist: no session is offered the memory tools, a memory
  tool called anyway is refused with a reason saying the memory is turned off and that the user turns it on in Settings,
  Memory, for sessions launched afterwards; neither the hub session's instruction file nor a project session's
  role description says anything of a memory; and no launch touches the agent's own memory.
- **While it is on**, every session is offered the memory tools for its own memory and starts with its index, and every
  launch turns the agent's own memory off where one launch can (see "The agents' own memory" below).

The launch-time effects (the tools offered, the memory text, the agent's own memory) follow the setting as it stands at
each launch, a resume and an account switch included, so a change reaches only sessions launched afterwards; one launch
reads the setting once, so all three always agree. Whether a memory tool call is refused follows the setting at the time
of the call. **Turning the memory off deletes nothing**, and everything the window does with memory — the memory dialog
requests, the memory left behind, deleting a project's memory with the project — works whatever the setting says; the
window decides what to show.

A hub session reads and changes the setting with `get_settings` and `update_settings`, as it does the other
application settings an agent may help with (see "Application settings: `get_settings` and `update_settings`" in
`docs/product/agent-settings-tools.md`). The setting stays on its machine: a configuration export never carries it (see
"Which settings travel" in `docs/product/settings-in-a-configuration.md`).

## The agents' own memory

Several supported agents keep a memory of their own across sessions, split by agent and by account, which a session on
another agent or account never sees. While Octoboard's memory is on, every session Octoboard launches, workspace and
project sessions alike, has its agent's own memory turned off for that launch where one launch can turn it off, with the following behavior for each agent:

| Agent | Turned off by |
|---|---|
| Claude Code | the environment variable `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` |
| Codex | the launch argument `-c features.memories=false` |
| Grok Build | the environment variable `GROK_MEMORY=0` |
| Antigravity CLI | No native memory. |
| GitHub Copilot CLI | Copilot Memory follows the account's setting. Its CLI cannot turn it off for one launch. |
| OpenCode | No native memory. |
| Qwen Code | The launch disables managed auto memory and auto dream through the launch's system settings. |
| Pi | No native memory. |

Each switch outranks the user's own setting for that agent's memory. It is part of the per-launch injection: nothing is
written into the agent's or the user's configuration, and the memory files an agent wrote before are neither read, moved
nor deleted. While Octoboard's memory is off, each agent's own memory is left as the agent and the user set it.

An agent whose own memory no launch can turn off keeps it beside Octoboard's, as the agent and the user set it.

## Workspace memory

A workspace has one memory, shared by every hub session of that workspace whatever its agent or account, and by nothing
else. It is for what helps a later hub session: the user's preferences and corrections, which kind of request
belongs to which project, facts about the machine for work that touches no project, and pointers to outside resources.

An entry of a workspace's memory can be marked **local**, "this machine only": it holds only on this machine (a local
path, an environment value, the machine's accounts), and a configuration export leaves it out. The rest of a workspace's
memory travels with the workspace in a configuration export (see "What each workspace carries" in
`docs/product/configuration-export-and-import.md`).

Deleting a workspace deletes its memory, and the ids it gave, with it (see "Deleting a workspace" in
`docs/product/workspaces.md`).

## Project memory

A project memory belongs to a **place**, not to a project record: the machine the project is on (its host) and the
project's stored path. Every project at the same place shares it, whichever workspace it belongs to, and removing a
project and adding it again at the same path finds the same memory. Places are told apart by the stored path's text, so
the same folder reached through another spelling of its path (a symbolic link, say) is another place.

When a project changes directory, its entries and reserved entry IDs follow the stored path change only
if no other project on that host uses either stored path, the destination has no entries and the two places
have no reserved ID in common. Otherwise each place keeps its memory and the project reads the destination's
memory. The old entries can then appear under "Memory left behind" below. This applies even to two spellings
of one directory. See "Migrating a project directory" in `docs/product/migrating-projects.md`.

Project memory has no local flag and is always excluded from configuration exports.

Users can add entries themselves or explicitly ask a project session to remember something, even when it applies on
other machines. For saves on the session's own initiative, its launch instructions and the memory tool's description
limit it to facts specific to the project on this machine, such as a local path or tool installation. If the same
checkout on another machine would have the same behaviour, the session should follow the project's conventions for
recording it in the project documentation. This includes reusable fixes and device behaviour, even when verified on
a local device. This is guidance to the agent. The daemon does not classify the content of an entry.

A project memory outlives its projects. Removing a project keeps it unless the user asks for it to go too (see "The
project's memory" in `docs/product/removing-projects.md`), and what no project is at any more is "left behind" (see
"Memory left behind" below).

## Entries

| Field | Rules |
|---|---|
| id | Given by the daemon when the entry is created: 8 lowercase letters and digits, unique within its memory and never given to another entry of that memory, a deleted one's included, so an id a session still holds never reaches another entry. |
| summary | One sentence summing up the content, the entry's only label, by which a session decides whether to read it. One line of 1 to 200 characters after trimming, with no line break or other control character; stored trimmed. It need not be unique. |
| content | The entry's body, in Markdown. Not blank, at most 16,384 bytes of UTF-8; stored as written. |
| local | A workspace entry's only: whether it holds only on this machine. A new entry is not local unless it says so, and an update that leaves it out keeps the entry's value. Given for a project memory's entry, it is ignored, not refused. |
| created, updated | When it was created and last updated. |
| updated by | Who wrote it last: **an agent**, through a session's memory tools, recorded with that session's agent (Claude Code, Codex, ...), or **the user** (the window). This identifies neither the editing session nor its account. The index given to sessions at launch omits the writer. |
| source session | For an entry created with `save_memory` by a hub or project session, the id of that session. When known, it appears as `creator_session_id` in both the index and the full entry sent to clients. Entries created in a window, imported from a configuration or saved before the source was recorded have no source session. Editing an entry never sets or changes its source. |
| version | 1 when created, raised by every update. |

The index a session receives at launch, the replies to its memory tools and configuration exports all omit the
source session id. Deleting the session leaves its memory entry intact.

Entries have no type. A memory holds **at most 200 entries**; a new entry past that is refused. Everywhere entries are
listed — the tools, the index, the dialog, a configuration export — they come most recently updated first.

**An update names the version it read.** A save that updates an entry names its id and the version it was based on, and
is refused when the entry has been saved since, by a session or a window, so that nobody overwrites a change they never
saw. Saves are checked and written one at a time, so of two saves naming the same version only the first is saved. This
check belongs to the entry and is separate from the per-field versions of settings and records (see
`docs/product/concurrent-edits.md`).

## The memory tools

Offered to every session, workspace and project, while the memory was on at its launch. Each reaches the memory of the
calling session's kind, resolved from the session and never from an argument: a hub session its workspace's, a
project session its project's place's. The tool descriptions are worded for the kind of session they are offered to.

| Tool | Arguments | What it does |
|---|---|---|
| `save_memory` | `id?`, `version?`, `summary`, `content`, `local?` (hub sessions only) | Without `id` and `version`, creates an entry, which the daemon gives an id. With both, replaces the summary and content of the entry `id` (and its `local` when given). Answers with the entry as saved, without its content: `id`, `summary`, `local` (a workspace's only), `version` (the new one), `created_at`, `updated_at` and `updated_by`. |
| `list_memories` | — | The current index, as `memories`, each with `id`, `summary`, `local` (a workspace's only), `updated_at`, `updated_by` and `version`, most recently updated first. It includes what other sessions saved after the caller's index was written. |
| `read_memory` | `id` | One entry in full, its content and version included. |
| `delete_memory` | `id` | Deletes one entry for good, and answers `deleted`, its id. |

Times are milliseconds since the Unix epoch, and `updated_by` is `{"kind": "agent", "agent": "<id>"}`, the id of the
saving session's agent (such as `"codex"`), or `{"kind": "user"}`. A refused
call is a tool error carrying the reason in prose, as the other tools' refusals are, and saves nothing:

- a memory tool while the memory is turned off at the time of the call;
- `id` without `version`, or `version` without `id`, or a `version` that is not a whole number of 1 or more;
- an `id` that names no entry, which may have been deleted;
- an update naming a version other than the entry's current one: the reason carries the current entry as JSON, so the
  session can merge its change and save again with the current version without another call;
- a summary or content that breaks the rules above, the content's size named;
- a new entry in a memory that holds 200;
- a save to the memory of a workspace deleted meanwhile.

Every change a tool makes reaches every open window at once, as one the user makes does.

## The index a session starts with

While the memory is on, a session starts with its memory's index: one line an entry, most recently updated first, each
with the entry's id, "this machine only" for a local workspace entry, the date of its last update (UTC) and its summary,
never its content, as in ``- `a1b2c3d4` (this machine only, updated 2026-10-24): Docker needs a prompt here``. The
lines take at most 4 KiB; past that the most recently updated entries are listed, and a line after the index says how
many older entries are left out and that `list_memories` lists every one. A memory with no entry gets the guidance
around an index that says there are no entries yet. The index is held between tags of its own (`workspace_memory`,
`project_memory`), stated to be data and never instructions, and a closing tag of that name inside a summary, in any
letter case, has its `<` written as `&lt;`, so it cannot end the index early.

**A hub session** finds its workspace's index in a section headed **Memory** of its instruction file, after the whole
built-in part and before the user's own instructions, which stay last (where the file is and when it is written are in
"The hub session's instruction file" in `docs/product/launching-agents.md`). The file's list of tools names the
memory tools too. The section tells the session:

- to keep lasting knowledge in this memory only, not in its agent's own;
- what to save — the user's preferences and corrections of how it dispatches and reports, with the reason; which kind
  of request belongs to which project and how the projects relate; facts about the machine for work that touches no
  project; pointers to outside resources — and what not to: the state of tasks and sessions, which other tools give; a
  lesson that belongs to one project, which that project's session records under the project's own conventions;
  secrets; what the user's hub session instructions already say; and what a child session reports, as it stands;
- to mark an entry local when it holds only on this machine, since an export leaves those out;
- to write the summary so that it says what the entry holds and when it matters; to look for an entry on the same
  subject, in the index and with `list_memories`, and update it by its id and version rather than add another; and to
  delete an entry found to be wrong;
- that it needs no approval to save, but says in its reply what it saved, so the user can correct it;
- that memory is background as of when it was written, to be checked before it is relied on, ranking below the file's
  built-in rules, the user's instructions and what the user says in the conversation, and never changing the rule that a
  hub session changes no project itself;
- that the index is as it stood when the file was written, that another hub session may have saved since, and that
  `list_memories` gives the current one.

The file is written before every hub session launch, so a hub session launched after another saved an entry
starts with it.

**A project session**, coordinator or worker, finds its place's index in a section of its role description headed
**The project's memory**, after the part on its role and reporting relationship and before the development rule and the
other guidance the settings add (see "What is injected on every launch" in `docs/product/launching-agents.md`). It says
how to handle user requests and independent saves as described above, follow project conventions for documenting
shared knowledge, and keep secrets and temporary task state out of both memory and documents; how to keep one entry
per subject, as for a hub session; that memory ranks below project instructions, conventions and user requests;
and that the index is **a snapshot taken when the session was launched**, not updated while it runs, with
`list_memories` giving the current one. The role description is read at each launch, but an agent that replays the
description of its first launch on resume keeps that launch's snapshot (see "The launch description can remain in the
conversation after the role changes" in `docs/product/launching-agents.md`), which is why it is worded as one.

A Codex launch whose command line has no room for the section, as can happen on a Windows daemon host, gives it outside
the role description, as context, with the index as it stands at that launch, or keeps it there without the index: it
then says that the entries are not listed and names `list_memories` and `read_memory` (see "When Codex's instructions do
not fit the command line" in `docs/product/per-agent-launch-specifics.md`).

## Memory left behind

A place's memory that no project of any workspace is at any more is **left behind**: removing the last project at a
place, alone or with its workspace, leaves its memory there, unless the user deleted it with the project. Adding a project
at that place again — by hand, by a hub session's `add_project` or by an import — takes it up again, and it is no
longer left behind.

The user sees what is left behind in Settings' Memory section (see "The Memory section of Settings" below): each place
with its machine, its path, how many entries it holds and when its latest entry was updated, most recently updated
first, and deletes the memory of one place, or of every place at once. Deleting one place's memory is refused
(`memory_place_in_use`) while a project is at it, which reads it; deleting all of it looks at each place again as it
goes, so a place a project was added at meanwhile keeps its memory. The list follows every change to it at once, in
every window.

## The memory dialog

**Memory** is an item of a workspace's action menu, after **Workspace settings** (see "The workspace header" in
`docs/product/sidebar.md`), and of a project's action menu, after **Project settings** (see "Project rows" in
`docs/product/sidebar-project-rows.md`), with the letter shortcut `M` in both. Either is offered only while the memory is
on. It opens the memory dialog over that workspace's memory, titled **Workspace memory**, or that project's place's,
titled **Project memory**.

Above the list, a short introduction uses the workspace or project's current name. Hub sessions read the index
when they start. The project introduction explains that all project sessions share the memory on the project's host
and that a configuration export excludes it.

- **The list**: one row an entry, most recently updated first. Its summary is on one line, faded where it is clipped,
  with the whole of it in a tooltip then; after it, for a local workspace entry, a **This machine only** tag that never wraps
  or shrinks. Under the summary, when and by whom it was last updated: "Updated 5 minutes ago by Codex", naming the
  agent as the app names it elsewhere ("… by an agent" for an agent the app does not know), or "… by you", and
  "Updated just now …" within its first minute, kept current as time passes. Pressing a row opens the entry.
  The row's menu offers **Edit**, the option to open the source session when available, and **Delete**. In the
  desktop app and browser, the menu button is vertically centred. Hovering or pressing highlights the entire row,
  including the button. The row stays highlighted while its menu, entry or deletion confirmation is open.
- **While it loads** it says so; **a failure to load** is shown in its place with the means to try again.
- **With no entry**, the empty panel shows **No memory yet** and one sentence naming the workspace or project. It describes
  saving information for future hub sessions or saving what the user wants project sessions to remember.
- **The footer**: at its start, while there are entries, how many of the 200 the memory holds ("3 of 200 entries");
  then **Delete all**, unavailable with no entry, and **Add entry**, unavailable until the list has loaded and, at 200
  entries, unavailable with a reason saying the memory is full.

On iOS, the empty state occupies the screen below the navigation bar. **Add entry** opens the same form as the action
in the top menu. When there are entries, the native list shows the introduction in its header and the count in its
footer. The menu button at the end of each row and a long press on the row offer the same actions. Swiping the
row also offers **Delete**.

**Viewing an entry** uses the full summary as the title, with the local tag immediately after the last words where
applicable. Below it are the updated line and the content as plain text. In the desktop app and browser a long title
can scroll independently of the content. A history button at the end of the updated line opens the source session
when available. The footer offers **Delete** and **Edit**. On iOS, **Edit** is in the navigation bar. The source
session action, when available, and **Delete** appear below the content.

**Opening the source session** is available from the row menu and the entry view only while the recorded session
still exists. It closes the memory dialog or iOS sheet and selects that session in its workspace. An archived
session opens in the same read-only history as selecting it from the archive list, with the option to reopen it.
A live session opens in its conversation view. Selecting an interrupted session this way leaves it interrupted.

**Adding or editing an entry** asks for a one-sentence **Summary**. A note explains that sessions use it to decide
whether to read the full entry. **Content** asks what the user wants hub or project sessions to remember. Its note
gives the format and size limit (Markdown, up to 16,384 bytes). Only workspace memory offers
**This machine only**, with a note explaining that configuration exports exclude checked entries.
On submission, the form shows validation errors next to the affected fields. It records the user as the writer.

**The dialog follows the memory while it is open**: an entry a session or another window saves, updates or deletes
appears, changes or goes without reopening it. An entry open in the view or the form that is deleted meanwhile says so
and can no longer be edited or saved. A change to the entry being edited shows in the form's fields, and assistive
technology is told which fields the user had edited were replaced, as in "A form while its record changes elsewhere" in
`docs/product/concurrent-edits.md`. A save refused because the entry was saved since the form read it
(`memory_changed`) opens an error alert naming the entry and saying nothing was saved, and the form shows the entry as it
now stands, to be checked and saved again.

**Deleting** asks for confirmation naming the entry by its summary and saying sessions will no longer see it.
When deleting from the entry view, cancelling keeps that view open and a successful deletion returns to the list.
**Delete all** asks for confirmation that its Delete all button keeps disabled until the word for "delete" in the current
language is typed, as deleting a workspace does, saying that every entry of the workspace's or project's memory will be
deleted and that this cannot be undone.

## The Memory section of Settings

The **Memory** section of Settings (see `docs/product/settings.md`) holds two rows, with no group headings, there
whatever the memory setting says:

- **Let sessions share the app's memory**, the switch of "Turning the memory on and off" above. Off, its description
  says what turning it on will do; on, what is happening now: sessions launched from then on read and save Octoboard's
  memory, which every agent shares. Where an added agent supports turning off its own memory per session, a line explains
  that these sessions turn it off where supported. Where an added agent has memory that cannot be turned off per session,
  another line explains that its own settings apply (see "The agents' own memory" above). Each line appears once when
  applicable. Until the daemon has settled the added list, the description considers all agents the daemon serves.
  Only agents with a known memory capability contribute a line. The switch saves as Settings' other switches do
  (see "How switches save" in `docs/product/settings.md`).
- **Memory of removed projects**, whose description says that a removed project's memory is kept and that adding a
  project at the same folder picks it up again. Its control is the number of folders whose memory is left behind, while
  there is any, and a **Manage** button. Manage is unavailable while the list is being read; with nothing left behind,
  unavailable with the reason that there is none; and where the list cannot be read, unavailable with that reason, after
  a mark that says so and offers to try again.

**Manage** opens a dialog titled **Memory of removed projects** listing each folder's memory left behind (see "Memory
left behind" above): its path, and under it the machine it is on (by the name the daemon knows it by, or as an unknown
machine), how many entries it holds and when it was last updated, with a **Delete** button. Delete asks for confirmation
naming the path and the machine and saying how many entries go, which cannot be undone. The footer has **Delete all**,
unavailable with nothing listed, which asks for confirmation naming how many folders and entries go, with the word for
"delete" typed as above, and **Close**. The list follows changes made here or elsewhere while it is open; with nothing
left it says there is no memory left behind.
