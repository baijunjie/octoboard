# Claiming branches no session is working on

A project session's `claim_branches` call asks the user to make it the **responsible session** (see "The responsible
session" in `docs/product/branch-responsible-session.md`) of local branches no session is working on — a branch made in
the user's own terminal, say, which no session's git reported creating. `transfer_branches` moves only a branch some
session is responsible for (see "Transferring branches between sessions of an owner" in
`docs/product/branch-responsible-session.md`); a branch nobody holds can be given a responsible session only this way,
and only with the user's approval. Once claimed, the branch is the caller's exactly as one its own git created: it
carries the caller's responsible-session badge, and archiving or deleting the caller cleans it up as its own (see
`docs/product/branch-and-worktree-cleanup.md`).

It is a session request (see `docs/product/session-requests.md`): nothing is claimed on the call alone, and it shares
with `request_session` the user's approval, automatic approval, the wait and its limit, the raised hand, the ways a
request ends, the rule of one request per session, and the outcome message written into the caller's session (see
"Approving requests automatically", "Waiting for the answer", "How a request ends" and "The outcome message" in
`docs/product/session-requests.md`). It is approved automatically under a setting of its own, **Automatically approve
branch claims**, independent of the others (see "Automatically approve branch claims" in
`docs/product/agent-behavior-settings.md`). Where those sections say a request refused, timed out or withdrawn started
nothing, for this request it claimed nothing. What follows is what differs.

## Who is offered the tool

Every project session, a coordinator or a worker, whoever owns it. A console session is responsible for no branch and
is not offered it; a call from one is refused as a tool it cannot call.

Every project session's role description describes it: it asks the user to make the session responsible for branches
no session is responsible for, or whose recorded session no longer exists; `list_project_branches` shows who is
responsible for each; a branch another session holds is not claimable, and its owner moves it instead; archiving the
session cleans up what it claimed like its own branches; and the call waits for the user's answer. The tool's
description adds that it is to be used only for branches the agent is to work on or answer for, when the user asked or
the work the user gave it is on those branches, and that the agent asks the user first when their intent is unclear.
`transfer_branches`' description, and the role description of a session that can own sessions, say that a branch nobody
is responsible for is taken with `claim_branches`. These are instructions for the agent; the user's approval is what
Octoboard enforces.

## The call

| Argument | Required | Contents |
|---|---|---|
| `branches` | yes | Local branches of the repository the caller's project is in, by name, at least one. Read as `transfer_branches` reads them: a list of strings with no blank name, each name trimmed and taken once. Each is matched exactly against the repository's local branches, so a revision expression (`main~1`, `main@{1}`) names no branch. |
| `target_branches` | no | An object mapping a claimed branch, by name, to the local branch it will be merged into, which is recorded as its target branch (see "Target branches and fork points" in `docs/product/revert-gate.md`). Names and targets are trimmed. A branch left out has no target branch. |

There is no argument for a project: the branches are always those of the caller's own project's repository. The
records belong to the repository, so with two projects in one repository a session of either can claim a branch of it.

## Which branches can be claimed

A branch can be claimed when it is a local branch of the repository and one of these holds:

- it has **no record**;
- its record names a session that **no longer exists** (`origin.session_state` `gone` in `list_project_branches`; see
  "Listing a project's branches" in `docs/product/what-every-session-reads.md`);
- its record was made for an **earlier branch of the same name**, deleted and created again since; the claim replaces
  that record.

A branch some session that exists is responsible for — archived or not, the caller included — cannot be claimed: only
a transfer moves it.

A record needs the commit and the time the branch was born at, so **a branch whose reflog does not begin with its
creation cannot be claimed** — one in a repository that keeps no reflog for it (`core.logAllRefUpdates` off, as a bare
repository has it by default), or one whose first reflog entry `git gc` has expired. In a repository whose references
are kept in **reftable** format there are no reflog files: there the branch's current tip and the time of the claim
stand in for its birth, or, for a branch whose record names a session that no longer exists, that record's birth is
kept.

## What is refused before the user is asked

**A call that could never be carried out is refused before the user is asked**, with the reason in prose, no dialog
shown and nothing changed:

- `branches` left out, empty, not a list of strings, or holding a blank name;
- a `target_branches` that is not an object, that names a branch not among `branches`, whose target is blank or not a
  string, or that names a branch as its own target;
- a caller whose project is no longer on record, or a project that is not in a git repository;
- a branch that is not a local branch of the repository, which the refusal names with the project;
- a branch whose reflog does not record its creation (see above);
- a branch held by a session that exists. The refusal names the holder and says who can move it to the caller, as it
  stands to the caller:
  - the caller itself: there is nothing to claim;
  - a session the caller owns: the caller moves it to itself with `transfer_branches`, `from` that session;
  - the caller's own owner: the caller asks it to move the branch with `transfer_branches`;
  - a session that shares the caller's owner: the caller asks that owner, named, to move it with `transfer_branches`;
  - anyone else's session: the holder can be moved only between its owner's own sessions (the owner is named where
    there is one), so the caller asks the user to decide what is to become of it;
- a target branch that is not a local branch of the repository.

The branches are checked in the order given, and the refusal names the first that cannot be claimed.

## On approval

Once the user approves — or the request is approved automatically under the user's setting to approve claims on
branches without asking (see "Approving requests automatically" in `docs/product/session-requests.md`) — each branch
is **checked again and claimed only where it is still claimable** at that moment, under the same protection every
write to the repository's records takes, so that of a claim and a transfer racing for a branch only one lands. A branch
that a session that exists has become responsible for meanwhile, that is gone, or whose reflog no longer records its
creation, is not claimed and stays as it was.

For each branch claimed, its record is written as attribution writes one (see "What the record is" in
`docs/product/branch-responsible-session.md`):

- its birth: the commit and the time of its first reflog entry (in a reftable repository, as above);
- its responsible session: the caller, with the caller's created name at that moment cut to its first 80 characters,
  responsible from that moment;
- its target branch: the one `target_branches` gives for it, else none; its fork point is the commit of its birth.

**Nothing in git or on disk changes.** A branch stays checked out wherever it is, with whatever uncommitted changes its
worktree holds; uncommitted changes do not stop a claim. No other session is told.

At most 1,000 branches of one repository carry a record, the ones created longest ago dropped past that (see "What the
record is" in `docs/product/branch-responsible-session.md`). Where the repository is at that limit, a claimed branch
created longer ago than every record it keeps would be dropped at once, so it is **not claimed**, and asking again does
not change that.

The caller gains nothing else, and keeps running unchanged.

The call returns, whatever came of the branches — nothing claimed at all is a result too, not an error:

| Field | Contents |
|---|---|
| `claimed` | Per branch claimed: `branch`, `worktree`, `worktree_status` and `uncommitted_changes`, as `transfer_branches` gives them (see "Transferring branches between sessions of an owner" in `docs/product/branch-responsible-session.md`). |
| `not_claimed` | The names of the branches not claimed, for either reason above. |
| `note` | Prose saying who approved — the user, or Octoboard under the user's setting to approve claims on branches without asking; the branches the caller is now responsible for, each with its target branch where one was given; that nothing changed in git or on disk; and that archiving the caller cleans them up like branches it created itself. Branches that had become held or were gone by then, and branches too old for the records the repository keeps, are named in sentences of their own, the latter saying asking again will not change it. |

The outcome message written into the caller's session carries the same note and names `claim_branches` as the call it
is about.

## When an approval cannot be carried out

As for `request_session`, an approval that cannot be carried out claims nothing and returns a tool error saying the
claim on branches was approved but could not be carried out, with the reason (see "When an approval cannot be carried
out" in `docs/product/session-requests.md`). For this request it is for one of these reasons:

- the caller's process ended before the approval was carried out;
- the caller's project was deleted meanwhile, which fails with the code `unknown_project`;
- the records or the repository's branches could not be read or written.

The window that approved shows the reason in an error alert about the requesting session. An automatic approval shows
no alert.

## The confirmation dialog

A plain confirmation with no editable field, titled "Claim branches?", with two buttons, **Refuse** and **Claim
branches**, which shows and behaves as every session request's dialog does (see "The confirmation dialog" in
`docs/product/session-requests.md`).

- **One sentence says who asks and for what**: it names the requesting session by its displayed name (see "Displayed
  names" in `docs/product/session-titles.md`; its id where the window does not know the session) and the project whose
  branches it asks to claim, saying no session is working on them.
- **A second sentence names the branches**, each as code, joined as the window's language joins a list, saying the
  requesting session would then be working on them and that archiving it cleans them up like branches it created.
- **Nothing the agent wrote is shown**: the request carries no text of the agent's, so the dialog has no disclosure of
  one. The branches it names were each checked, when the call was made, to be one no session that exists is
  responsible for.
