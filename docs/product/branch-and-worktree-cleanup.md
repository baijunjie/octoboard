# Branch and worktree cleanup

When sessions are archived or deleted, Octoboard removes the git branches those sessions were working on, and the
linked worktrees that have them checked out, wherever git can remove them safely. What git refuses stays unless the
user's confirmation takes it along. Removing a project with its folder moved to the Trash takes the project's outside
worktrees, and where the repository outlives the folder its sessions' branches, along with the folder (see "With a
project's folder moved to the Trash" below). Archiving itself is in "Archiving, interruption and resuming" in
`docs/product/archiving-and-resuming-sessions.md`, and deleting in `docs/product/deleting-sessions.md`.

## What is bound to a session

Sessions store no branch or worktree of their own.

- **A local branch is bound to a session** when its record names that session as the branch's responsible session
  (see "The responsible session" in `docs/product/branch-responsible-session.md`) and it is still the branch that
  record was made for. A branch transferred is bound to the session it was handed to, and a branch claimed to the
  session that claimed it (see `docs/product/claiming-branches.md`). A branch no session's git reported creating, and
  that no session has claimed, has no responsible session, so it is never bound and never touched by this cleanup.
- **A linked worktree is bound** when it has such a branch checked out.
- Only the repository of the session's project is looked in. A hub session has no project, so nothing is bound to
  it.
- What an archive or a deletion takes into account is everything bound to every session it archives or deletes: the
  sessions an owner's archive takes along, and the archived sessions deleted with an archived owner, included.

## Which archives and deletions remove them

- **The user's** archive of a session (with every unarchived session under it), deletion of one session (with the
  archived sessions deleted along), deletion of every archived session at once, and deletion of an unused session.
- **An agent's**: `archive_session`, `archive_self`, and the archive a `done` report with no open items brings (see
  "Archives made by an agent" below).
- **Octoboard's own** deletion of archived sessions whose conversation is gone (see "Deleting archived sessions whose
  conversation is gone" in `docs/product/deleting-sessions.md`), and a scheduled task's automatic archive of a session
  its run started (see "Archiving the sessions a run starts" in `docs/product/scheduled-tasks.md`). They ask nothing,
  so they force nothing.

Ending a session's process otherwise — an interruption, an account switch — removes nothing, and neither does the
archive that ends a handoff to another agent (see `docs/product/handing-off-sessions.md`). Removing a project
without moving its folder to the Trash ends its sessions and removes no branch or worktree, and neither does deleting
a workspace.

## Where each item stands

| Where it stands | What happens without the user's word |
|---|---|
| A worktree with no modified or untracked files, or whose directory is already gone | Removed (`git worktree remove`, unforced) |
| A branch merged into its upstream — into the main worktree's `HEAD` when it has none — and checked out in no worktree that stays | Deleted (`git branch -d`) |
| A worktree with uncommitted changes (modified or untracked files) | Kept; the confirmation can force it |
| A worktree with initialized submodules | Kept; the confirmation can force it |
| A branch not merged as above | Kept; the confirmation can force it |
| A worktree locked with `git worktree lock` (git's lock, not "Locking a session" in `docs/product/sessions.md`) | Kept; the confirmation can take it, under a choice of its own |
| A merged branch checked out in a bound worktree git refuses to remove (uncommitted changes, submodules or a lock) | Kept with that worktree; deleted with it once every worktree holding it is forced |
| A branch checked out in a worktree the confirmation cannot force — the main worktree, one not bound, or a bound one that is never touched | Kept, whatever is asked |
| A worktree that is a project's folder or holds one — any project's — or that is the home folder, the root of a disk or a folder holding Octoboard's own data, or of which that cannot be told (see "A worktree that is or holds a project's folder" below) | Never touched |

- **A branch pushed to its upstream counts as merged into it**, so it is deleted locally even when it is merged
  nowhere else; its remote branch stays.
- The main worktree is never removed.
- Worktrees go first, then branches, so a branch whose only worktree has just gone is deleted after it.
- A worktree whose status cannot be read is not removed, and is reported (see "What is left is reported" below); for
  the forcing rules it counts as having uncommitted changes.

## A worktree that is or holds a project's folder

No cleanup — a session's, or a project's removal with its folder moved to the Trash — removes, forces or moves to the
Trash a linked worktree that is a project's folder or holds one, since that project's files would go with it. Holding
the common directory of a project's Git repository counts as holding that project's folder, as a main worktree holds
the repository a linked worktree elsewhere works from. A session's cleanup looks at every project, its own included; a
project's removal at every project but the one removed. A project's folder that holds the worktree, as one with its
worktrees laid out inside it (`<project>/.worktrees/x`) does, does not keep it.

Nor does any cleanup remove a linked worktree that is the home folder, the root of a disk (`/` or a mount point), or a
folder that holds Octoboard's own data, judged by the same rules as a project's folder moved to the Trash (see "Moving
the project folder to the Trash" in `docs/product/removing-projects.md`). A session's cleanup keeps it as `failed`, with
the cause `protected_folder`, and always reports it as left (see "What is left is reported" below); a project's removal
neither lists nor takes it, and it stays unreported, as a worktree that is another project's folder does.

- **Folders are told by what they are on disk** (device and inode), not by how their paths are written: a symbolic
  link, a spelling that differs only in letter case, a bind mount, or a macOS firmlink naming one folder makes no
  difference. Another project whose path is a file is held by the worktree when the folder holding that file, or
  holding the file a link at that path leads to, lies in it.
- **Another project's path that has nothing at it, or cannot be read for want of permission,** is compared by its
  path's text instead, as written and, where it resolves, as resolved, with the worktree's path as written and as
  resolved. A worktree whose directory is already gone is compared only that way, as it holds no project's files
  otherwise.
- **When it cannot be told, the worktree is kept, as one that holds a project's folder is**: where another project's
  path fails with another error, lies on a file system that reports no inode, does not answer within about 5 seconds (as
  on a mount that hangs) or is still not answering an earlier look, where the worktree's own directory cannot be read or
  resolved, or where the home folder or Octoboard's data folder cannot be looked at, so that whether the worktree is the
  one or holds the other cannot be told. It is never removed or forced, and it is always reported as left, where a
  worktree known to be or hold a project's folder is reported only when the user forced it in an archive or deletion
  (see "What is left is reported" below).
- **A session's cleanup decides again when it removes.** Its confirmation offers no such worktree to force, so one that
  could not be told when the confirmation looked, but can be at the removal, goes only as an unforced
  `git worktree remove` takes it; git keeping it, it is reported like any other item the confirmation did not list.
- **A project's removal keeps what its confirmation showed staying**, even once it can be told (see "With a project's
  folder moved to the Trash" below).
- **A project's removal also looks again when it carries out.** Right before it moves the outside worktrees it takes to
  the Trash — once its sessions' processes have ended — it looks again at each of them. One that has come to be or hold
  another project's folder, or to be the home folder, the root of a disk or a folder holding Octoboard's own data, by
  then stays, and so does the branch it has checked out, neither of them reported. One of which that cannot be told by
  then stays and is reported as left, like any other worktree that cannot be told, the branch it has checked out staying
  unreported. When the projects cannot be listed at that point, none of the outside worktrees it takes can be told.

## The confirmation

The confirmations for archiving a session, deleting one archived session and deleting every archived session at once
each look up what is bound to the whole scope when they open. Their Confirm button shows as pending, and cannot be
pressed, until the answer arrives. An inspection that fails counts as finding nothing to force.

An archive also inspects background processes and offers separate stop or keep choices; these do not keep any branch
or worktree (see "Processes in an archive confirmation" in `docs/product/background-processes.md`). When an archive's
scope changes, its confirmation inspects that scope again before it can be confirmed.

Each branch or worktree choice has its own unchecked checkbox. The label names what it removes and how many.
Below the hint, the triangle before **Details** aligns with the checkbox label. The expanded text aligns with
the word **Details**. The disclosure starts collapsed and stays as the user sets it while shown.
It groups items by the reason Git keeps them, with a line stating the reason above
each group (see "Disclosures in a dialog's body" in `docs/product/dialogs.md`). A worktree
is named by its path, with the home directory written as `~` (see "How paths are shown" in
`docs/product/settings.md`), and the branch it has checked out (or that its `HEAD` is
detached); a branch by its name. Paths and branch names are plain monospace text. Each worktree shows a folder glyph
before its path, then a branch glyph and branch name on a separate line below it. The glyphs share a column, as do the
path and branch text; wrapped paths and branch names keep their text indentation. A detached `HEAD` note occupies the
line below the path, aligned with the path text.

- **What git cannot remove safely** — worktrees with uncommitted changes, worktrees with initialized submodules, and
  unmerged branches, one group each — comes under **Also force-remove the worktrees and branches Git keeps (n)**. Its
  hint says that their uncommitted changes and unmerged commits cannot be recovered. Checked, those worktrees are
  removed with `git worktree remove --force` and those branches deleted with `git branch -D`.
- **Locked worktrees** come under a block of their own, **Also delete the locked worktrees (n)**, each one marked, by
  an amber badge after its name, when it has uncommitted changes. Its hint says they go despite their locks and cannot
  be recovered. Checked, they are removed past the lock (`git worktree remove` forced twice); the branch one had
  checked out then follows the branch rules above.
- Neither block is shown while it has nothing to cover.
- **What a ticked option does is said in plain body text**, never inside an alert (the confirmation is a warning modal;
  see "Destructive confirmations" in `docs/product/dialogs.md`). Each option ticked adds a line: that it also
  permanently deletes that many worktrees and branches Git keeps, or that many locked worktrees, uncommitted changes
  included; the line goes again when the option is unticked. In the archive confirmation these lines come right under
  the options, in its **Worktrees and branches** section, and the sessions archived along are a section of their own
  (see "Archiving, interruption and resuming" in `docs/product/archiving-and-resuming-sessions.md`). In a deletion's
  confirmation they are its consequences, below its options and above its buttons: a first line summarizes the sessions
  deleted along with the session, or how many are deleted along with all the archived sessions, the list of those
  sessions, where there is one, follows it, and the lines of the ticked options come after the list. A deletion's
  confirmation with nothing else taken along has no consequences until the first tick.
- **How a ticked option changes the confirm button** — its label, and for archiving its danger colour — is set in "What
  a confirmation's confirm button names" in `docs/product/dialogs.md`.
- **A choice holds for the list it was made over.** A list that changes while the confirmation is open — a session
  joining the scope, say — unchecks its checkbox again, so nothing the user has not seen listed is forced.
- **A force goes only as far as the user was shown.** An item forced is removed only while it still stands as it was
  listed: a worktree in another state by then, or with uncommitted changes the confirmation did not show, is left and
  reported. An unmerged branch is forced only while it still points at the commit it pointed at when the confirmation
  looked, so a branch that has gained commits since is left and reported, and those commits are not deleted with it.
  A branch merged in the meantime is deleted without force.
- Unchecked, the listed items are kept, and are not reported afterwards while they stand as they were listed; an
  unmerged branch kept is reported again once it points at another commit.

**When the sessions and their queues need no confirmation** (see "Archiving, interruption and resuming" in
`docs/product/archiving-and-resuming-sessions.md`), the menu's Archive and the row's Archive button first ask the
daemon what is bound to the session. Anything git refuses, a locked worktree or a background process offering a
keep choice opens the confirmation.
Pressing Archive again while the answer is on its way does nothing. A session archived or gone by the time the answer
arrives is left as it is, one that has come to need the confirmation for other reasons gets it, and when another dialog
has opened in the meantime nothing is done.

Deleting an unused session never forces removal, even when queued messages require confirmation (see "Deleting an
unused session" in `docs/product/deleting-sessions.md`).

## When the removal runs

- **After the archive or deletion has been made**: its request is answered, and its confirmation closes, without
  waiting for the removal.
- **Once the processes of the sessions archived or deleted have ended**, since an agent still running may be working in
  its worktree. The wait gives up after 30 seconds and the removal goes ahead; an unforced removal still refuses a
  worktree with changes.
- **A session resumed or reopened in the meantime is skipped**: what is bound to it stays.
- The removals of one repository run one at a time.
- **A failure never fails the archive or deletion**, which stands either way. The item that could not be removed stays
  where it is.

## What is left is reported

After a user's archive or deletion, and after a project's removal with its folder moved to the Trash, what was to go
and is still there is reported to every window as one error alert, `session_branches_not_removed`, titled "Branches
and worktrees not removed" (see `docs/product/error-alerts.md`). It groups the items by why each is still there, in
this order, each group led by one line saying so over the names:

- removing it failed — with git's message, or why the move to the Trash failed, under the item's name as a block of
  code;
- the worktree has uncommitted changes; the worktree has initialized submodules;
- the worktree is locked — each one marked when it also has uncommitted changes;
- the branch is not merged;
- the branch is checked out in a worktree that stays;
- the worktree is a project's folder;
- the worktree is the home folder, the root of a disk, or holds Octoboard's own data, so it was kept — with no reason
  under the item's name;
- whether the worktree is or holds another project's folder could not be checked (see "A worktree that is or holds a
  project's folder" above) — with no reason under the item's name, and after the names a note that it may hold
  another project's files, and that once it can be read, what is in it should be checked before removing it by hand.

Items are named as in the confirmation (see "The confirmation" above). With more than one group, a line saying these
were to be removed and are still there comes first; with a single group its lead line stands alone.

The alert's recovery guidance is to open a Terminal in the repository — from the project's action menu, when the
project is still there — deal with what is reported for each item, then remove it with Git or move it to the Trash, or
leave it in place. An alert whose every item is a worktree kept for its folder — one that is the home folder, the root
of a disk or holds Octoboard's own data, or one of which it could not be checked whether it is or holds another
project's folder — has no recovery guidance of its own.

What is reported:

- every item that could not be removed;
- every worktree kept because whether it is or holds another project's folder could not be told;
- after an archive or deletion, every worktree kept because it is the home folder, the root of a disk or holds
  Octoboard's own data;
- every forced item still there, whatever keeps it now. After an archive or deletion, that includes a forced worktree
  that came to be or hold a project's folder before its removal ran, reported in the project's-folder group;
- every item git refuses that the confirmation did not list as kept in the state it stands in now: one that came to
  stand so after the confirmation listed it, or that was never listed;
- after a project's removal, a branch still checked out in a worktree that was to go and did not.

What is not reported:

- items the user chose to keep, while they stand as they were listed (an unmerged branch, while it points at the
  commit it was listed at);
- a branch checked out in a worktree that stays, unless the user forced that branch in an archive or deletion. After a
  project's removal, such a worktree is one the removal does not take — the main worktree, one not bound, or one that
  is or holds another project's folder, that is the home folder, the root of a disk or a folder holding Octoboard's
  own data, or of which that cannot be told, even when that is found only as the removal carries out — or a locked
  worktree the user chose to keep;
- a worktree known to be a project's folder or to hold one, unless the user forced that worktree in an archive or
  deletion. After a project's removal it is never reported, nor is one that is the home folder, the root of a disk or
  a folder holding Octoboard's own data.

Nothing is shown when nothing is left.

What Octoboard's own deletion of archived sessions whose conversation is gone, or a scheduled task's automatic archive,
leaves is not reported to anyone: it is only written to the daemon's log.

## Archives made by an agent

`archive_session`, `archive_self`, and the archive a `done` report with no open items brings (see "The hub
session's tools" and "A session archiving itself" in `docs/product/hub-orchestration.md`, and "Automatic archiving" in
`docs/product/reporting-to-owners.md`)
remove what is bound to the sessions archived the same way, and **never force anything**: an agent's archive removes
no worktree with changes or submodules, no unmerged branch and no locked worktree. An unmerged branch that a worktree
kept for its uncommitted changes, initialized submodules or lock has checked out is left, and judged beforehand, as
checked out in a worktree that stays, where the user's confirmation lists it among the unmerged branches it can force
along with that worktree. No error alert is shown for what an agent's archive leaves; the agent is told instead:

- **`archive_session`** waits for the removal and answers with `branches_left`, one entry per item left — its `kind`,
  `branch`, `path` where it is a worktree, and the `reason` in plain text — and a `note` saying how to clean them up
  (deal with what keeps each, then `git worktree remove` and `git branch -d`). Both are absent when nothing is left.
- **`archive_self`** answers before the caller's process ends, so its `branches_left` is what the removal will leave as
  judged before the archive, with a note saying so.
- **A `done` report** that archives the session names in its answer the bound branches and worktrees that will not be
  removed, judged the same way.

Beforehand, any session can read what such an archive would do with each branch a session is responsible for, and
with the worktree that has it checked out, as `archive` in `list_session_branches` (see "Reading the branches a session
is responsible for" in `docs/product/branch-responsible-session.md`); the tool's description tells the agent to read it
before archiving to decide on `keep`.

**`archive_session` with `keep`** (`true` or `false`, `false` when left out) removes nothing and waits for nothing:
every branch and worktree stays as it is, bound to the session it was bound to, and comes back with that session when it
is reopened — a worker being reopened by its coordinator. The answer has no `branches_left`; it carries `branches_kept:
true` and a `note` saying the branches and worktrees were left as asked and that `list_session_branches` lists them.
Archiving a coordinator with a parent archives the sessions under it too, and the note names the branches each of those
keeps, by session id. It also says how to have the branches now: those of the archived session itself move to a session
of the caller's with `transfer_branches` with `from` set to it; those of the sessions archived with it are not the
caller's to name as `from`, so the caller reopens the archived session with `resume_session` and a `text` asking it to
transfer them to itself, then hands them on from it once it is idle. The tool's description tells the agent to use
`keep` when the work on the branches is not done with or someone may want it. Nothing an agent sends forces a removal:
there is no `force_remove`, forcing being left to the user's confirmation (see "The confirmation" above).

Example of an `archive_session` answer with something left:

```json
{
  "session": "…",
  "status": "archived",
  "branches_left": [
    { "kind": "worktree", "branch": "feat/x", "path": "/work/repo-x", "reason": "it has uncommitted changes" },
    { "kind": "branch", "branch": "feat/x", "reason": "it is checked out in a worktree that stays" }
  ],
  "note": "…"
}
```

## With a project's folder moved to the Trash

Removing a project without moving its folder to the Trash touches no branch or worktree. Moving the folder to the
Trash (see "Moving the project folder to the Trash" in `docs/product/removing-projects.md`) takes along what would
otherwise be left without its folder:

- **When the folder holds the repository** — the repository's common git directory is inside the folder — every
  linked worktree of that repository outside the folder is moved to the Trash, bound to a session or not, one with a
  detached `HEAD` included, since none of them works once the repository is gone. The branches go with the repository.
- **When the repository outlives the folder** — the folder is part of a bigger repository, or is itself a linked
  worktree — the linked worktrees outside the folder that are bound to the project's sessions are moved to the Trash,
  the repository's worktree records are then pruned, and the branches bound to the project's sessions are deleted,
  permanently. A branch the confirmation listed as going is forced (`git branch -D`), merged or not, but only while
  it still points at the commit it pointed at when the confirmation looked. Any other branch — one that has gained
  commits since, or one the confirmation did not list — is deleted only when merged (`git branch -d`, merged as in
  "Where each item stands" above); otherwise it is left and reported as not merged, so commits made after the
  confirmation are not deleted with it. A branch still checked out in a worktree that stays is not deleted. It is
  reported only when that worktree was to go and did not — a forced locked worktree with uncommitted changes the
  confirmation did not show, say, or one whose move to the Trash failed; a branch checked out in a worktree the
  removal does not take (see "Never touched" below), or in a locked one the user chose to keep, is not reported.
- **No safety check is made on what the confirmation listed**: an outside worktree is moved to the Trash whatever it
  holds, uncommitted changes included, and a listed branch is deleted merged or not, at the commit shown (above). What
  is moved can be recovered from the Trash; a deleted branch cannot.
- **A locked worktree** goes only when the user chooses so (below), and only while it has no uncommitted changes the
  confirmation did not show. Where the repository outlives the folder, its changes are read again right before it is
  moved; where the folder holds the repository, they are read when the removal starts, before the project's sessions
  are ended and the folder goes to the Trash, since they can no longer be read once the repository has gone. It is
  moved to the Trash first and only then unlocked, where the repository outlives the folder, so one whose move fails
  keeps its lock. A branch a locked worktree has checked out goes only with it.
- **Never touched**: the main worktree, a worktree that is another project's folder or holds one, one that is the home
  folder, the root of a disk or a folder holding Octoboard's own data — neither listed nor reported — and one of which
  that cannot be told (see "A worktree that is or holds a project's folder" above). One that cannot be told is reported
  as left, and listed by the confirmation as staying when it could not be told by then; where the repository outlives
  the folder, a branch such a worktree has checked out is left, unreported, as one checked out in a worktree that stays.

**The confirmation** looks up what goes along each time its option to move the folder to the Trash is ticked, and
again, still open, after a removal with that option ticked is refused as protected, as shared or as a failed move;
its Confirm button is pending until the answer arrives, so a retry carries out what is shown then. Under the option, a
**What goes with it (n)** disclosure, collapsed by default, groups the items, named and set out as in "The
confirmation" above, as moved to the Trash with the folder (the outside worktrees) and deleted permanently (the
branches). Under it, a **What stays (n)** disclosure, collapsed by default, lists the outside worktrees held back
because whether they are or hold another project's folder could not be told, in one group whose lead line says they
stay for that reason; they are counted neither in what goes nor in the consequences. Locked worktrees come after them
as a plain block of their own, as in "The confirmation" above: the checkbox **Also move the locked worktrees to the
Trash (n)**, its hint, saying they go despite their locks and can be recovered from the Trash, and a Details disclosure
over them. A branch a locked worktree has checked out is counted among what goes only while that box is checked.

In the confirmation's **Project folder** section, under the options (see `docs/product/removing-projects.md` for the
confirmation's other sections), a line appears while the Trash option is ticked for each kind of item that goes — that
it also moves that many worktrees outside the folder to the Trash, and that it also permanently deletes that many
branches of the project's sessions — and, while the locked box is checked, that it also moves that many locked worktrees
to the Trash, uncommitted changes included. When the lookup fails, no line is added: an amber warning mark named that
the other worktrees are unknown follows the Trash option's label instead, its popover saying that worktrees of the
repository outside the project folder may be moved to the Trash with it, and its branches deleted permanently. When
the lookup failed because the user's `git` could not be found (see "Where `git` is found" in
`docs/product/project-git-status.md`), the mark, named the same, goes on to say that Git is not installed or not on
`PATH`, with the remedy to install it where sessions run, make sure it is on `PATH` and try again, and its popover ends
with **Download Git** then **Try again** (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`). Try
again closes the popover and looks up what goes along again, as a person's request, so it finds a Git installed since;
the mark stays, its Try again busy and Confirm pending, until the answer arrives.

The mark is announced, whatever the lookup failed on, a lost connection included: its sentence that worktrees may go
along is heard once, as a status that does not interrupt, a short moment after the mark appears — as the option is
ticked, or as a Try again on the missing-Git mark fails again, in whatever words, so each failing retry is heard again.
The plain mark that takes the missing-Git mark's place when its retry fails for another reason or the connection is lost
is heard the same way. Unticking the option takes the mark away, and with it an announcement not yet heard. When the
missing-Git mark goes — the lookup succeeds, or turns into the plain mark because it fails for another reason or the
connection is lost — keyboard focus that was on the mark or in its popover moves to the Trash option's checkbox.

A removal that would be refused (see "Moving the project folder to the Trash" in
`docs/product/removing-projects.md`), whether as protected, as shared, or as a failed move because a folder it depends
on could not be looked at or did not answer in time, lists nothing, adds no line and shows no unknown mark; confirming
it shows the refusal.

**What goes is worked out again when the removal is made**, while the folder is still there, so what changed after the
confirmation listed it is taken into account — except that a worktree the confirmation's latest lookup held back
stays held back even if it can be told by then, and is reported as left, since the confirmation showed it staying.
The confirmation sends back the token that lookup's answer carried (the `inspection` param); the daemon keeps it until
the project is removed, so a removal that fails before it stands, retried with it, holds the same worktrees back. A
token the daemon no longer keeps — pushed out once four newer tokens of the same project are kept, or a restart of
the daemon in between — holds nothing back, and the removal judges each worktree afresh. It runs after the project has
been removed and its sessions' processes have ended, waiting as in "When the removal runs" above; the project's
removal stands whatever happens to it, and what is still there is reported as in "What is left is reported" above.
When what goes along cannot be worked out at all, the folder is still moved and the project removed, but no worktree
outside the folder is touched, and where the repository outlives the folder no branch either (where the folder held the repository, its branches went with it). Every window is
then shown an error alert, `project_branches_not_determined`, titled "Branches and worktrees left in place", naming the
removed project and saying that the worktrees outside its folder, and its branches if the repository stays, were left,
with the reason under the sentence as a block of code. Its recovery guidance is to open a Terminal in the repository and
run `git worktree list` and `git branch` to see what was left, then remove what is no longer needed with Git, or leave
it in place. When the reason is that the user's `git` could not be found (see "Where `git` is found" in
`docs/product/project-git-status.md`), the sentence says so — Git is not installed or not on `PATH`, so the related
worktrees and branches could not be determined — and the guidance first asks for Git to be installed where sessions
run and put on `PATH`, with no step to try again, since the removal is done, then gives the guidance above on what was
left; the footer offers **Download Git** before the acknowledgement button (see "Recovery and unexpected errors" in
`docs/product/error-alerts.md`), and the reason is shown as for any other. When the folder's own move fails, the project
is not removed and nothing else goes.
