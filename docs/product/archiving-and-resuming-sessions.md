# Archiving and resuming sessions

How a session's process is ended by archiving or by an interruption, how a session without a process — interrupted or archived —
is resumed or reopened, how the interrupted sessions are resumed when Octoboard starts, when its
conversation can no longer be resumed, and how long archived sessions are kept.
Sessions themselves and locking are in `docs/product/sessions.md`, their statuses in `docs/product/session-statuses.md`;
deleting sessions for good is in `docs/product/deleting-sessions.md`.

## Archiving, interruption and resuming

**Archiving** ends the agent's process and keeps the session and its record. The agent is asked to
exit first (`SIGTERM`) and is killed only if it is still there 3 seconds later.

**The launch's background processes are stopped too, except those the user kept.** This includes attributed helpers
that detached into terminal sessions of their own or outlived the command that started them. The stopping rules,
restart recovery and boundaries are in "Automatic stopping and its boundaries" in `docs/product/background-processes.md`.
Shell terminals have their own closing rules (see "Closing a shell terminal" in `docs/product/shell-terminals.md`);
a daemon going down on an internal failure is in "Crashes and forced termination" in
`docs/product/application-lifecycle.md`.

**The session's composer queue is dropped**, each unsent message's content handed back in a notice of its own (see
"Lifetime of the queue" in `docs/product/composer-queue.md`).

**The session's unanswered questions are withdrawn**, and its Questions panel goes (see "One unanswered set per session"
in `docs/product/questions-panel.md`); an interrupted session keeps them until it is resumed or archived.

Archiving is available for a session that is not already archived, including an interrupted one, subject to "Locking a
session" in `docs/product/sessions.md`. A console session is archived from its own row's menu, like any other (see
"Console sessions and project sessions" in `docs/product/sessions.md`). The user archives a session from its row's menu.
A session at its prompt or interrupted, with no unarchived session under it, is archived at once, since nothing is cut
short, unless a branch or worktree bound to it needs the user's word or its process inspection finds a tree old enough
to offer a keep choice; one starting, at work, waiting for the user, dormant, at its prompt with background tasks
listed (*working in background*, or one whose tasks are all standing, such as a server it started; see "Standing
background tasks" in `docs/product/background-tasks.md`), being resumed, or with an unarchived session under it asks
for confirmation first. The confirmation says the session is being archived and can be restored from the archive if
the user wants to continue the conversation, and, for a session at its prompt with background tasks listed, that its
background work stops. Under that it has up to three sections, each under its own
heading, in this order, each shown only while it has something to show and set apart from the one above it by a
divider:

- **Archived with it (n)**, the sessions under it that are archived along with it (see below);
- **Worktrees and branches**, the choices of taking along what git refuses to remove and locked worktrees, with the
  lines saying what a ticked choice does right under them (see "The confirmation" in
  `docs/product/branch-and-worktree-cleanup.md`);
- **Background processes**, the processes the archive stops, with the choice of keeping those that can be kept
  running (see "Processes in an archive confirmation" in `docs/product/background-processes.md`).

A session that has never been used offers **Delete** in the confirmation instead, unless it is still starting (see
"Deleting an unused session" in `docs/product/deleting-sessions.md`). An archive confirmed there that fails is reported
in an error alert titled "Could not archive the session", and the confirmation stays open. Once the processes have
ended, an archive removes the git branches the archived sessions were working on, and the linked worktrees that have
them checked out, where git can do so safely; its confirmation lists what git refuses, and locked worktrees, with the
choice of taking them along (see `docs/product/branch-and-worktree-cleanup.md`). Archiving a session that is still
*starting* stands: it is archived at once, and its agent's process is ended as soon as it comes up. An archived session
keeps its pin, if it had one (see "Order of projects and sessions" in `docs/product/order-of-projects-and-sessions.md`).

Besides the user, five things archive a session: its owner, explicitly; a project session's own report saying the work
is finished with nothing left open (see "Automatic archiving" in `docs/product/reporting-to-owners.md`); a console
session or independent project session archiving itself, which it can do only once every session under it is archived
(see "A session archiving itself" in `docs/product/hub-orchestration.md`); a handoff to another agent, which
archives the original once its place has moved (see `docs/product/handing-off-sessions.md`); and a scheduled task with
automatic archiving on, which archives a session its run started once that session's first turn ends (see "Archiving
the sessions a run starts" in `docs/product/scheduled-tasks.md`). Each archives that one
session and nothing else, except that an owner archiving a coordinator archives it as an owner, under the
rules below.

**Archiving an owner — a console session, or a project session that has started sessions — follows its bindings.** It
reaches every session **under** it: the sessions bound directly to it and, for a console session, those under a
coordinator reporting to it, including descendants of an already archived coordinator (see "Coordinators with a parent
session" in `docs/product/hub-orchestration.md`). This includes sessions the user opened and later bound to the owner,
as well as sessions started by the owner.

- **The user's archive confirmation lists every unarchived session under the owner**, with its current status, under its
  **Archived with it (n)** heading. The list follows the current bindings while the confirmation is open. Confirming
  ends and archives the whole group, even if descendants are starting, working, waiting for the user or at their prompt.
  It does not require archiving them separately first.
- **Agent tools and automatic reports retain the running-session safeguard.** If any descendant has a process
  running, including a launch, resume or account switch in progress, archiving the owner is refused and nothing
  changes. The refusal counts and names those sessions. With none running, the owner and its remaining unarchived
  descendants are archived together.
- All paths check the owner and every descendant for a lock before ending any process or archiving any session;
  an already archived descendant's lock also blocks the operation (see "Locking a session" in
  `docs/product/sessions.md`).
- Sessions outside those bindings are not touched. Ending an owner's process for an account switch archives
  nothing (see `docs/product/switching-session-accounts.md`).

**Resuming** an interrupted session happens by selecting it, or by pressing "Resume" on its conversation view's card (see
"Resuming on selection, and the card" in `docs/product/conversation-view-of-interrupted-and-archived-sessions.md`, which
also names the two ways of showing an interrupted session that do not resume it), or, for a project session, by giving
its conversation's session ID in the session dialog's **Resume conversation** tab (see "Resuming or going to a session
of this project from the tab" in `docs/product/resuming-a-conversation-by-its-session-id.md`). **Reopening** an archived
session is the same relaunch, but selecting an archived session does not do it: the session is shown, still archived,
with its history in place of its conversation view (see `docs/product/session-history.md`), and is reopened by pressing "Reopen"
on its conversation view's card, in a focus mode's archived-row action menu (see "What both views show" in
`docs/product/focus-mode.md`), in the archive view (see "The archive view" in `docs/product/archive-view.md`), or, for a
project session, by giving its conversation's session ID in the session dialog's **Resume conversation** tab (see
"Reopening an archived session from the tab" in `docs/product/resuming-a-conversation-by-its-session-id.md`). Each
relaunches the same agent in the same directory and reassembles everything Octoboard injects. An owner session resumes
or reopens a session of its own with `resume_session`, optionally with another model, reasoning effort or compatibility
switches (see "The console session's tools" in `docs/product/hub-orchestration.md`), finding its interrupted sessions
with `list_sessions` and its archived ones with `list_archived_sessions` (see
`docs/product/what-every-session-reads.md`); any other session can ask the user to resume or reopen a project session,
by its conversation's session ID, with `request_resume_session` (see
`docs/product/requests-to-resume-a-conversation.md`). Both relaunch it as above.

- Where the agent has a stored conversation, that conversation is resumed.
- A session that **nobody ever typed into** has no stored conversation on the agent's side; resuming it opens a fresh
  conversation in its place, in the same project and under the same session. A session opened to resume a conversation
  is the exception: it has that conversation from the start (see
  `docs/product/resuming-a-conversation-by-its-session-id.md`).
- A resume carries no opening prompt, so the session comes up at the agent's prompt.
- A resume or reopen the user starts from the window on an account whose last change of sharing is incomplete asks
  the user first, and nothing is relaunched when that is cancelled (see "Starting a session on an account whose last
  change is incomplete" in `docs/product/sharing-the-default-configuration.md`).
- A session relaunches with the account and the config directory it last recorded for its agent — the one it was opened
  with until it is switched to another account (see `docs/product/switching-session-accounts.md`), not the console's
  current reference — and is refused if that directory no longer exists, but only when the session has a conversation to
  resume; one with none yet, opened and never typed into without resuming a conversation, launches into the missing
  directory instead (see "Agent config directories" in `docs/product/consoles.md`).
- **A session whose conversation its agent no longer has is not reopened.** Before anything is relaunched, the session
  is looked up in its agent's own records (see "When a conversation can no longer be resumed" below). When its
  conversation is proven gone, the resume or reopen is refused with `conversation_unresumable` and nothing is
  relaunched, its archived owners included: the session stays archived or interrupted, as it was. Its error alert is
  an actionable failure, not an unexpected one (see "Recovery and unexpected errors" in
  `docs/product/error-alerts.md`), whose next step is to archive the session if it is not archived already, delete it,
  and start a new session to carry on the work. Anything short of proof launches as before, with the launch's own
  refusals: a pinned account directory that no longer exists is still refused as in the bullet above
  (`config_dir_unreachable`). A record that was looked for everywhere and not found, without that being proof (see
  "When a conversation can no longer be resumed" below), resumes with the agent's own resume of the conversation, and
  the banner over the session's conversation view carries the standing notice `conversation_record_not_found`, saying the record was not
  found and the agent was asked to resume anyway, what it finds being shown in the conversation view (see
  `docs/product/standing-session-notices.md`).
- **A Codex conversation that Codex itself archived is brought back first.** When the session's rollout is only in the
  account's `archived_sessions/`, Octoboard runs `codex unarchive` for it under the session's account, then resumes it.
  If that fails, the reopen is refused with `provider.codex.unarchive_failed`, carrying Codex's own message, and the session is
  left as it was. Its error alert is an actionable failure too, whose next step is to check that Codex runs in the
  login shell and can read its account directory, then reopen the session, and if it still fails, delete it and start
  a new one.
- **A Claude Code conversation held by a background session is freed first.** Claude Code can run a conversation as a
  background session (`claude --bg`, or `claude --bg --resume <id>`), under the conversation's own id, which outlives
  the terminal that started it, and it refuses to resume a conversation held that way. So every launch that resumes a
  Claude Code conversation — a resume or reopen, a resume at start, `resume_session`, a new session opened on a found
  conversation, and the relaunches for a model change, an account switch or a change of the account's sharing — first
  stops the background session holding that conversation, under the account it launches on, then resumes as usual.
  Stopping keeps the conversation but ends whatever that background session was running, without asking and with no
  notice in the app; the daemon's log records it. It is best effort: if the background sessions cannot be listed or
  stopped, the launch goes on and meets Claude Code's refusal, and the session does not come back. The listing,
  `claude agents --json`, changes no configuration file except in a config directory where Claude Code's first-run
  set-up or migrations are still to be done (see "Claude Code's first-run set-up" in
  `docs/product/account-quota-readings.md`). It runs only with
  Claude Code 2.1.169 or later, the release whose listing names each background session by the id `claude stop`
  takes, or one whose version is unknown; with an older version it is skipped. Continuing a
  conversation from Claude Code's agents view forks it under a new id, which never holds the original, so it is not
  involved. A launch that resumes no conversation runs none of this.
- **Reopening a session whose owner is archived reopens its archived owners first, level by level from the topmost
  down**, then the session itself, so what the session reports reaches a running owner: a session bound to an archived
  coordinator whose console session is archived too brings back the console session, then the coordinator
  with a parent, then itself. The walk goes up through the owners that are archived and stops at the first that is not;
  an owner that is only interrupted is not relaunched by this. If an owner cannot be reopened, the whole reopen fails
  with its reason: the owners already brought back stay reopened, and the rest, the session included, stay as they were.
  Likewise, if the owners came back and it is the session's own relaunch that then fails, they stay reopened.
  - The session and every owner about to be reopened are looked up in their agents' records before the first owner is
    relaunched, so a session refused with `conversation_unresumable` leaves its owners archived too. The session's own
    `codex unarchive` also runs before any owner is relaunched, so its failure leaves the whole group as it was; an
    archived Codex owner's runs just before that owner's own relaunch, and its failure is that owner's refusal.
  - **An archived owner whose conversation is proven gone does not stop the reopen**: the owner is relaunched into a
    fresh conversation, without the context of its earlier one, as a session nobody typed into would be, and the
    session is then resumed as usual. What is left of the owner's old conversation's records stays in the agent's
    directory (see "Moving the agent's own records to the Trash" in `docs/product/deleting-sessions.md`).
- **Reopening an owner on its own reopens nothing bound to it**, and reopening a session reopens none of the other
  sessions bound to the same owners. The group comes back one session at a time, from the session the user asked for.
- Resuming a session whose process is already running is refused. The refusal a double-click produces is not surfaced
  to the user.

An interrupted session and an archived session are relaunched the same way; the difference is how the session got
there, where it is listed, and that selecting an archived one does not relaunch it.

### Resuming the interrupted sessions at start

Every daemon start leaves the sessions of the previous run interrupted, apart from those whose process a process
holder kept running and the start adopted (see "Starting up" in `docs/product/application-lifecycle.md`). While
**Resume sessions on start** is on (see that section in `docs/product/general-settings.md`), the start then resumes, on its
own, every session that is interrupted by then: the ones the previous run had a process for when it ended and that no
holder kept running, however it ended (a quit, a termination signal, the system ending the user's session, or a crash
or restart whose holder did not survive or was not taken over), and the ones already
interrupted before, whether a session whose agent the user quit in its conversation view, one an earlier run left or one whose
resume failed. An archived session is not among them, and neither is an adopted one, which never stopped, nor one a
process holder the start cannot connect to may still run, which stays claimed (see "A holder that cannot be connected
to" in `docs/product/process-holders.md`); while such a holder may run a session the daemon has no record of placing,
the resumes wait until every such holder is connected to or gone. The setting is read once, at the start; turning it
on later resumes nothing until the next start. The daemon does this whichever client, if any, is connected.

- **Each is relaunched as an interrupted session is resumed** (see above), with no opening prompt: a session whose
  conversation is proven gone, for instance, is not relaunched and stays interrupted.
- **At most three resumes run at once**, each starting **400 ms** after the one before it. A session comes after the
  session it reports to when both are among them, so what it reports reaches a running owner; otherwise they go oldest
  first.
- A session the user has resumed or archived in the meantime is left as it is. One found already being started by
  another resume — its owner's reopening, say — is tried once more after the rest.
- **Nobody is told**: no alert, notice or toast. A session that could not be resumed stays interrupted, resumable with
  a click as usual, and the reason is written to the daemon's log.
- Once the daemon begins to shut down, no further resume starts (see "Quitting" in
  `docs/product/application-lifecycle.md`).

Nothing records why a session is interrupted, so none of this depends on how the previous run ended: a session still
starting when the run ended, or one a quit mid-burst never got to, is simply interrupted at the next start like any
other. In return, a session whose agent the user quit in its conversation view, or one whose resume failed, is resumed again at
the next start while the setting is on; the user archives a session they do not want back.

### When a conversation can no longer be resumed

Agents expire their own conversation records by their own rules, so the conversation of an interrupted or archived session can be gone
by the time it is reopened. Whether it can still be resumed is judged from the agent's own records, **looking only at
the account the session is on** — the account directory it last recorded, or the agent's default account — and only
for the agent's id of the session's current conversation. A copy left in another account by an earlier account switch
does not count. The answer is one of three:

- **Resumable**: the record is there. A session with no conversation yet (see the bullet on a session nobody ever
  typed into, above) is always resumable, since it relaunches into a fresh conversation.
- **Unresumable**: the record is proven gone from the account. A record not found is proof only where this agent's
  records, as the version of its CLI now installed for the account writes them, have been seen recognised: in this
  daemon's run, a running session of that agent, launched on that same version, wrote a record Octoboard's search
  found. A release that renames or moves its records leaves none recognised, so under it a record not found proves
  nothing and the answer is unknown, as it is for a version that cannot be read and after the daemon starts, until a
  session of that version writes again. What is in the table below is proof only with that sighting; OpenCode, whose
  answer is OpenCode's own listing, needs none.

  | Agent | Unresumable when |
  |---|---|
  | Claude Code | no project directory of the account holds the transcript `<id>.jsonl`; a directory of the session's subagents' transcripts left without it does not count |
  | Codex | no rollout of the conversation, plain (`.jsonl`) or compressed (`.jsonl.zst`), is under the account's `sessions/` or `archived_sessions/`; a thread that had a turn reverted is one conversation, so any of its files (the first rollout or a later history segment) keeps it from being unresumable |
  | Grok Build | never: a session directory missing locally is unknown, since Grok Build restores sessions from its own remote registry |
  | Pi | a complete search finds no matching record in the account's sessions tree, the alternate directory set by `PI_CODING_AGENT_SESSION_DIR`, or any records directory an earlier launch of the session used (see "Pi" in `docs/product/per-agent-launch-specifics.md`) |
  | Qwen Code | a complete search finds no chat file. Title or runtime sidecars alone do not make a conversation resumable |
  | GitHub Copilot CLI | the session directory is absent from the searchable records directory. An index entry alone does not make it resumable |
  | Antigravity CLI | the per-conversation database is absent from the readable records directory |
  | OpenCode | a successful native listing of the default account omits the conversation |

- **Unknown**: neither can be proven — the record was searched for in full and not found, but the installed version's
  records were never seen recognised (above), which is the one case a resume tells the user of; the account directory
  cannot be read (missing, unmounted, permission denied), or holds none of the agent's records directories at all; the
  default account's location cannot be determined; the session's agent id is missing or is not a UUID; or the record
  could be behind a symbolic link or a directory that cannot be searched in full.

  A session of an account whose directory shares the default configuration (see
  `docs/product/sharing-the-default-configuration.md`) reaches its records through links, so it is always judged
  unknown: it is never deleted automatically as a session whose conversation is gone, and never refused with
  `conversation_unresumable`. Once the account's sharing has been turned off, its sessions' conversations are back in
  the account's own directories and are judged as usual.

Only an unresumable answer is acted on: it refuses the session's resume and relaunches an archived owner into a fresh
conversation (see "Archiving, interruption and resuming" above), and it lets an archived session be deleted
automatically (see "Deleting archived sessions whose conversation is gone" in `docs/product/deleting-sessions.md`).
An unknown answer is treated as resumable. Sessions read the answer beforehand as `resumable` (see "Session records"
in `docs/product/what-every-session-reads.md`).

### Switching a session's account

A session can be moved to another account of its own agent, ending and relaunching its process with its conversation
carried along. The user does it from the session's **Switch account** submenu, and an owner with the
`switch_session_account` tool for a session of its own; how, and what is carried, is in
`docs/product/switching-session-accounts.md`. Octoboard does it by itself, where the user has turned that on, when a
session's turn stops on its account's usage limit (see `docs/product/automatic-account-switch.md`).

### Handing a session off to another agent

A session's work can be moved to a new session of another agent, which takes its place — its owner, its branches and
the sessions it owns — and reads a package built from its conversation, while the original is archived. The user
starts one from the session's **Hand off** menu item, and an owner with the `handoff_session` tool for a session of its
own; see `docs/product/handing-off-sessions.md`.

### Opening a session in its agent's app

A session of an agent with a desktop application of its own (Claude Code, Codex) can have its conversation opened in
that application. A session that is not archived yet is archived first, after the user confirms, as the user's own
archive archives it, with the sessions under it, but with no branch or worktree removed; see
`docs/product/opening-a-session-in-its-agents-app.md`.

### Archived sessions

A project's archived sessions, and a console's archived console sessions, stay until the user deletes them (see
"Deleting archived sessions" in `docs/product/deleting-sessions.md`), the project is removed or the console is deleted,
or until Octoboard deletes them once their agent's conversation is proven gone (see "Deleting archived sessions whose
conversation is gone" in `docs/product/deleting-sessions.md`). They are listed most recently archived first, and
reached:

- from the project's or console's "View archive" submenu, as the archive preview described in "The archive view" in
  `docs/product/archive-view.md`;
- from either focus mode, as that same preview, within that focus mode's scope;
- from the archive view, with all of them;
- by any session, with `list_archived_sessions`, newest archived first (see "Listing archived sessions" in
  `docs/product/what-every-session-reads.md`).

How each of those looks and behaves is in "Project rows" in `docs/product/sidebar-project-rows.md`, "The archive view"
in `docs/product/archive-view.md`, and `docs/product/focus-mode.md`.
