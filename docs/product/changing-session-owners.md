# Changing a session's parent

A session's reporting relationship can change after it opens. Its **parent session**, called `owner` in the API, can
transfer it to another parent with `transfer_session`, or make it independent with `release_session`. An independent
project coordinator can set a parent with `bind_to_session`. None of these tools asks the user. From the session's
menu, the user can also release a session to work independently, or bind an independent project session to an owner.
The rules and messages below are theirs. The one other change is a handoff to another agent — made by the user, or by an
owner with `handoff_session` — which binds every session the original owns to the receiving session (see
`docs/product/handing-off-sessions.md`). A released session is independent, and can be bound again like any independent
project session. Every connected window shows the change at once, the session moving to its new place in the sidebar and
focus modes.

## Who can own a session

Every binding made this way keeps the same rules. The new owner must be:

- a **hub session of the session's own workspace**, or a **project coordinator of the session's own project**. A
  worker cannot have child sessions, so orchestration stays at most two levels deep, and no binding can close a cycle;
- **running** — it has a process, and is neither interrupted nor archived;
- **not the session itself.**

A session that has sessions of its own — archived ones included, since its owner can reopen them — can only be bound to
a hub session: bound to a project session it could own none. A call that breaks a rule is refused and changes
nothing — a transfer with the reason in prose, a bind with the codes below; so is one whose binding changed while it was
being made — the session bound elsewhere meanwhile, it gained sessions of its own, or the owner can no longer own
sessions — which says to look again before retrying. `transfer_session` and every bind are also refused, changing nothing, while the session being rebound, or an
owner involved — the owner it is to be bound to, or a transfer's earlier or new owner — is being started, resumed,
handed off, switched to another account, having its branches transferred or having its owner changed; the reason says to
look again once that is done.

A **bind** — the user's from the window (see "Binding a session from the window" below) or a session's own
`bind_to_session` — is refused with a code, and changes nothing:

| Refused | Code |
|---|---|
| A hub session, which is never bound | `hub_session_never_bound` |
| An archived session | `session_archived` |
| A session that already has a parent | `session_already_bound` (names the `session`) |
| An owner that breaks a rule above — the session itself, not running, unable to own sessions, in another workspace or project, or a project session while the session has sessions of its own — or that stopped being able to own the session while the binding was being made, the session having gained sessions of its own or the owner no longer able to own sessions; the last case's reason says to look again before retrying | `owner_cannot_own` (names the `session` and the `owner`) |
| The session is being started, resumed, handed off, switched to another account, having its branches transferred or having its owner changed | `session_changing` |
| The owner is being started, resumed, handed off, switched to another account or having its owner changed | `session_owner_changing` (names the `owner`) |

An id that names no session, the session's or the owner's, is `unknown_session`. Through `bind_to_session`, every
refusal reaches the model as its reason in prose.

## Handing a session to another owner

`transfer_session` is offered to every session that can own sessions: a hub session or a project coordinator.

| Argument | Required | Contents |
|---|---|---|
| `session` | yes | The session to transfer: one of the caller's (`yours: true`). |
| `to` | yes | The new owner's session id. |
| `note` | yes | The transfer note, for the new owner: what the session is doing, where it stands and what is left. |

Besides the rules above, it is refused for a session that is not the caller's (as for `instruct_session`) and for
transferring a session to the caller itself. The session itself may be running or not; only the new owner must be
running. One with no process running is told of its new owner when it next starts (see "A change of owner told at the
next launch" below).

Once transferred, the session is bound to the new owner and reports to it, and the caller no longer drives it. Nothing
else is moved: the sessions bound to it stay bound to it. A coordinator transferred to a hub session keeps its role;
handed to a project session it is a worker, and every report panel page it pushed is withdrawn (see "When a session
becomes a worker" in `docs/product/report-panel.md`). A worker keeps that role wherever it goes.

Both sessions concerned are told, by messages written through the delivery every message takes (queued while one cannot
take a message; see "Messages held until a session can take them" in `docs/product/message-delivery.md`):

- **The session**, when it is running, is told its owner has changed — which session transferred it to which, by kind,
  id and title — that it takes work only from the new owner, or from the user typing in its terminal, and reports to it
  with `report`, that this replaces what it was told of its owner when it was started, and that the earlier owner no
  longer drives it. A session that has lost the tools for owning sessions is also told it can no longer start or drive
  sessions, with the list of the Octoboard tools it has left, and that any pages it pushed to the report panel were
  withdrawn with the tools for them.
- **The new owner** is told which session transferred which session to it, by id, title and project, that the session is
  its own from now on and is driven with `instruct_session`, `archive_session` and `resume_session`, and, for a
  coordinator with a parent, that it keeps its own sessions, which the new owner can read but not drive; then the
  caller's `note`, every line quoted, followed by a closing line. Should a handoff archive the new owner while its
  message waits for it, the message goes, worded for it, to the session that took the new owner's place, which the
  moved session is then bound to (see "Reports and notices for an interrupted owner" in
  `docs/product/reporting-to-owners.md`).

**The new owner's message is sent only while the session is still bound to it.** This is looked at right before the
message is written, queued or kept for an interrupted owner, after any wait for an operation on the owner too (see
"Reports and notices for an interrupted owner" in `docs/product/reporting-to-owners.md`). Should the session have been
released, or bound to another owner, by then — or should the owner have been archived, with no session taking its
place, after the session left it — the message is dropped, neither written nor kept, so an owner is never told that a
session is its own when it no longer is. A message already written, queued or kept before the session left is not
withdrawn; a kept one carries the line saying that what it says may no longer hold (see "Each kept report and notice is
dated" under "Reports and notices for an interrupted owner" in `docs/product/reporting-to-owners.md`). The same holds
for the owner's message after the user binds a session from the window (see "Binding a session from the window" below).

Neither message spares the turn it starts a synthesised report: a session that carries on and stops without reporting is
reported on to its owner as usual (see "When a session does not report" in
`docs/product/reporting-to-owners.md`).

The call returns `session`, `owner` (the new parent's id), `owner_kind` (`hub` or `project`), `role` (`coordinator`
or `worker`) and a `note` saying the session now reports to the new owner (or has left it since, below) and is no
longer the caller's, and whether
each of the two was told, will be told as soon as it can take a message, is not running and will be told when it next
starts (the session only), could not be told now and will be told when it next starts (the session only: it had a
process, but its message could not be written, and it is owed a notice), is not running and will be told once resumed (the new owner, should it have been interrupted
by then: the message is kept for it, see "Reports and notices for an interrupted owner" in
`docs/product/reporting-to-owners.md`), could not be told, with the reason, or was not told because the message was
written into its input but its agent did not send it to the conversation — it is in the input box, or went to a view of
the agent's background agents — the user having been told to check the session (see "A message written but not sent" in
`docs/product/message-delivery.md`). The session counts as not told, with the reason, when Codex may have
taken its message without confirming it: the reason says the message may already be queued or running and will not be
sent again, so it is not to be sent again before the conversation is checked, and no notice is left owed for its next
launch (see "A message whose acceptance is uncertain" in `docs/product/message-delivery.md`). When the new owner could
not be told, the note says to tell it of the transfer with `inform_session`. When the new owner's message was dropped
because the session had left it, as above, the note says instead that the session went to that owner but has left it
since, and is no longer the caller's, and that the notice was not sent to its new parent because the session was no
longer bound to it by the time it could be written — without the hint to use `inform_session`; `owner` and
`owner_kind` still name the owner it was transferred to. When the new owner's message went to the
session that took its place after a handoff, as above, `owner`, `owner_kind` and the `note` name that session, the one
told and the session's parent now. Once the binding has changed the transfer stands, whatever became of the messages.

## Releasing a session from its owner

`release_session` is offered to every session that can own sessions: a hub session or a project coordinator. It
needs no approval.

| Argument | Required | Contents |
|---|---|---|
| `session` | yes | The session to release: one of the caller's (`yours: true`). |
| `note` | no | A parting note for the released session: what it should know to carry on without its owner. Trimmed; a blank note is ignored, and one longer than 4000 characters is refused. |

The user can release any project session with a parent, whoever its owner is, with **Unbind** in the sidebar's session
menu, which asks for confirmation first and takes no note (see "Unbinding a session from the window" below).

A released session is an **independent coordinator**, answering directly to the user:

- its parent is cleared, and its role is coordinator;
- it takes work only from the user typing in its terminal, and `report` is refused for it, since it has nobody to
  report to; no report is synthesised for it either;
- it has the project coordinator's tools, so it can start and drive sessions of its own (see "Project coordinators'
  tools" in `docs/product/hub-orchestration.md`), and it can be bound again, by itself with `bind_to_session` or by the
  user from the window (see "Binding a session from the window" below);
- what it had stays with it: a released coordinator keeps its child sessions and goes on managing them, and the branches
  the session is responsible for stay its own;
- its former owner no longer instructs or drives it: archiving that owner no longer takes it along, and nothing archives
  it on a `done` report. Releasing cuts no communication: either of the two can still tell the other something with
  `inform_session`, which the receiver weighs rather than obeys (see `docs/product/information-between-sessions.md`).

A session can be released whatever its state — running, interrupted or archived. The call is refused and changes
nothing:

| Refused | Code |
|---|---|
| A hub session, which is never bound | `hub_session_never_bound` |
| A session that is not bound | `session_not_bound` |
| A session that is not the caller's, or a `note` longer than 4000 characters (the tool only) | — |
| The session is being started, resumed, handed off, switched to another account, having its branches transferred or having its owner changed; the reason says to look again once that is done | `session_changing` |
| The owner it is bound to is being started, resumed, handed off, switched to another account or having its owner changed; the reason says to look again once that is done | `session_owner_changing` (names the `owner`) |
| Its binding changed while it was being released — it was bound elsewhere meanwhile; the reason says to look again before retrying | `session_binding_changed` |

The window's request is answered with these codes (an id that names no session is `unknown_session`); through the
tool, every refusal reaches the model as its reason in prose.

**The released session is told**, by a message written through the delivery every message takes (queued while it cannot
take one; see "Messages held until a session can take them" in `docs/product/message-delivery.md`), that it has no owner
now, having been released from the session it reported to — named by kind, id and title, as the <kind> session `id`
("title"), or as the session `id` when that session's record can no longer be read — and is the user's own session; that
it takes work only from the user typing in its terminal and is not to call `report`, which is refused for a session with
no owner; that this replaces what it was told of its owner when it was started; that it can start and drive sessions of
its own with `open_session` and the tools that go with it, calling `get_session` once with no arguments first so that
its tool list catches up (see "When a binding changes while a session runs" below), and can still tell its former owner
something with `inform_session`, which the former owner weighs rather than obeys; and the list of the Octoboard tools it
now has. A release made with a `note` ends that message with the note, marked as its former owner's, every line quoted,
followed by a closing line. One with no process running is told when it next starts instead, and so is one whose message
could not be written; the former owner and the note are kept with what it is owed (see "A change of owner told at the
next launch" below).

**The former owner is told only of the user's release**: an owner that releases a session itself is sent nothing, since
it made the call. When the user releases a session, its former owner, if it has a process running, is told by a message
written through the same delivery (queued while it cannot take one) which session the user released from it — by kind,
id and title — that the session has no owner now and answers only to the user, so it can no longer instruct, drive or
archive it, and the session does not report to it; that it can still tell the session something with `inform_session`,
which the session weighs rather than obeys; that it should no longer count on the session; and that any work it handed
the session is left with the user. A former owner with no process running is not told, then or later; a later attempt by
it to drive the session is refused as for any session that is not its own.

The call returns `session`, `role: "coordinator"` and a `note` saying that the session has no parent now, is no longer
the caller's, is the user's own session, is no longer instructed or driven by the caller and no longer reports to it,
though `inform_session` can still tell it something, and whether it was told, will be told as soon as it can take a
message, is not running and will be told when it next starts, could not be told now and will be told when it next starts
(it had a process, but its message could not be written), was not told because the message was written into its
input but its agent did not send it to the conversation, the user having been told to check the session (see "A message
written but not sent" in `docs/product/message-delivery.md`), or could not be told, with the reason: the case of a
message Codex may have taken without confirming it, as for `transfer_session` above. Once the binding is
cleared the release stands, whatever became of the message.

## Unbinding a session from the window

**Unbind** in the menu of a project session with a parent (see "Session rows" in `docs/product/sidebar-session-rows.md`)
releases nothing by itself: it opens a confirmation, **Unbind session**, a warning modal: the warning icon leads its
header (see "Destructive confirmations" in `docs/product/dialogs.md`), though the release is not destructive. Its body
names the session and its owner by their titles, each once, in a first paragraph saying that the session will no longer
report to that owner and will answer only to the user, until it binds itself to an owner or the user binds it to one
again (see "Binding a session from the window" below). A consequence line follows: the owner will
no longer be able to instruct it, archive it or give it to another owner, archiving the owner will not archive it, and
the two can still send each other messages. **Cancel** closes the confirmation and releases nothing. **Unbind**, the
primary button, which has keyboard focus when the confirmation opens, releases the session as "Releasing a session from
its owner" above describes, with no note, and closes the confirmation.

The confirmation reads the session and its owner as they stand while it is open:

- **The binding is gone.** When the session is released some other way, archived or deleted, or its owner no longer
  exists, the confirmation closes without a word. So does a confirmed release refused as `session_not_bound`, or as
  `session_binding_changed` once the session has no parent.
- **The binding moved to another owner.** The confirmation names the session's owner as it is now. A confirmed release
  refused as `session_binding_changed` while the session is still bound opens an error alert saying the session's
  owner changed while it was being released, with a line saying the confirmation now names its current owner and to
  unbind again if the user still wants to; the confirmation stays open.
- **The session or its owner is busy.** A confirmed release refused as `session_changing` opens an error alert saying
  the session is being started, resumed, handed off or switched to another account, is having its branches transferred
  or is being given another owner, so its owner cannot change now, with a line saying to wait for that to finish
  before trying again. One refused as `session_owner_changing` says the owner, named, is being started, resumed, handed
  off, switched to another account or given another owner, so sessions cannot be bound to or moved from it now, with a
  line saying to wait for that to finish, then try again. The
  confirmation stays open.

Every error alert a confirmed release opens is titled that the session could not be unbound, and leaves the
confirmation open for another try (see "The error alert" in `docs/product/error-alerts.md`).

## Binding a session from the window

**Bind to** in an independent project session's menu opens a searchable list of possible owners (see "Session rows"
in `docs/product/sidebar-session-rows.md`). The desktop window opens a dialog with focus in the search field.
The iOS app opens a sheet that can expand from medium to full height.

The list updates while it is open. It shows **Hub sessions** in the same workspace first, then **Project sessions**
that are other coordinators in the same project. The second group is available only if the session being bound has
no child sessions, even archived ones. Both groups list running sessions newest first by start time, excluding
sessions that are starting, interrupted or archived.

Each row shows the session's title and agent icon, with the agent and its account, when known, below the title.
The accessible name includes the same details. Search filters by title, agent or account. Empty groups disappear
with their headings. The list distinguishes having no possible owners from a search that matches none of them.

Choosing a row opens a confirmation naming both sessions. It explains that the session will take instructions from
the chosen owner and report to it, and what the choice means for its own work.

- With a **hub session** as owner, it stays a coordinator and can still start and manage sessions of its own.
- With a **project coordinator** as owner, it becomes a worker, loses the ability to start or manage other sessions
  and has its report pages withdrawn (see "When a session becomes a worker" in `docs/product/report-panel.md`).

**Cancel** returns to the list with the search intact. If the selected owner becomes ineligible before confirmation,
the choice is cleared. If the session being bound can no longer use **Bind to**, the picker closes.

Only **Bind** sends `bind_session`, naming the `session` and the `owner`. The desktop confirmation waits for the
answer. On iOS the sheet closes and **Bind to** is disabled for that session until the answer arrives. On success,
every connected window shows the session in its new place. The user can release it again with **Unbind**.

A refusal uses the codes in "Who can own a session" above and opens an error alert saying the session could not
be bound (see "The error alert" in `docs/product/error-alerts.md`). For `owner_cannot_own` it names the owner and
explains why it may no longer qualify. On desktop, the confirmation stays open for another try if both sessions
still qualify.

The request is answered as soon as the binding is written; the messages below follow it, so neither holds up the
answer. **Both are told**, by messages written through the delivery every message takes (queued while one cannot take a
message; see "Messages held until a session can take them" in `docs/product/message-delivery.md`): the session first,
then the owner, so the owner does not hear of a session it may drive before that session knows whose it is.

- **The session**, when it has a process, is told its role, coordinator or worker, and that the user set the owner —
  by kind, id and title — as its parent session; that it takes work only from it, or from the user typing in its
  terminal, and reports to it with `report` once per round of work, which replaces what its role description says
  about being independent and not calling `report`; that `done` with no open items archives it — for a coordinator,
  refused while a session it started is not archived — while `needs_decision` or open items leave it running; and that
  items that are the parent's to carry out go in `owner_items`, not `open_items`. A coordinator is told it keeps its
  child sessions and goes on driving them with `open_session` and the tools that go with it; a worker, that it can no
  longer start or drive sessions, with the list of the Octoboard tools it now has, and that any pages it pushed to the
  report panel were withdrawn with the tools for them. A session with no process running — an interrupted one, say —
  or whose message could not be written is owed a notice instead (see "A change of owner told at the next launch"
  below).
- **The owner** is told that the user bound the project session — by id, title and where it runs — to it; that the
  session is its own from now on, reports to it and is driven with `instruct_session`, `archive_session` and
  `resume_session`; the session's role — a coordinator, which keeps its child sessions, which the owner can read but
  not drive, or a worker, which cannot manage child sessions; that it had no parent session before; and what became of
  the session's own message:
  - that it is being told so — its message was written or queued, or its agent's own server may have taken it without
    confirming it, in which case it is not sent again;
  - that it is not running, and will be told when it next starts;
  - or that it could not be told now, and will be told when it next starts — it had a process, but its message could
    not be written, and it is owed a notice.

  Should a handoff archive the owner while its message waits for it, the message goes, worded for it, to the session
  that took the owner's place, which the bound session is then bound to (see "Reports and notices for an interrupted
  owner" in `docs/product/reporting-to-owners.md`). Like the new owner's message after a transfer, it is sent only
  while the session is still bound to the owner, and dropped should the user have released it, or it have been bound
  to another owner, before it could be written or kept (see "Handing a session to another owner" above). Nobody is
  told that it was dropped.

Once the binding is made it stands, whatever became of the messages.

## Setting a parent for an independent session

`bind_to_session` is offered to a project session that can own sessions, and refused once the caller already has a
parent (`session_already_bound`; see "Who can own a session" above): a coordinator cannot use it to move from one parent
to another.

| Argument | Required | Contents |
|---|---|---|
| `owner` | yes | The owner's session id. |
| `summary` | yes | What the caller is doing and what it needs from the owner, which reaches the owner as its first report. |

Setting a **hub session** as parent preserves the caller's **coordinator** role: it keeps the sessions it started
and goes on driving them (see "Coordinators with a parent session" in `docs/product/hub-orchestration.md`). Setting a
**project coordinator** as parent — allowed only without children, archived ones included — changes its role to
**worker**: it can no longer start or drive sessions, and every report panel page it pushed is withdrawn (see "When a
session becomes a worker" in `docs/product/report-panel.md`).

**The summary reaches the owner as the caller's first report**, through the ordinary reporting path (see
`docs/product/reporting-to-owners.md`), with the status `needs_decision` and no open items. Under the status line, a
sentence of Octoboard's own says the project session bound itself to the owner, is the owner's to drive from now on and
reports to it — and, for a coordinator with a parent, that it keeps the sessions it started and drives them itself,
which the owner can read but not drive — and that its summary follows; the caller's `summary` then follows quoted, as
any report's summary is (see "The report as the owner reads it" in `docs/product/reporting-to-owners.md`). It counts as
the caller's report for its current turn, so that turn ending without a `report` produces no synthesised report (see
"When a session does not report" in `docs/product/reporting-to-owners.md`).

The call returns `owner`, `owner_kind`, `role` (`coordinator` or `worker`) and a `note` telling the caller its role and
that it now reports to that parent; that from now on it takes work only from the owner, or from the user typing in its
terminal, and reports to it with `report` once per round of work, which replaces what its role description says about
being independent and not calling `report`; that `done` with no open items archives it, subject to "Automatic archiving"
in `docs/product/reporting-to-owners.md` — refused for a coordinator with a parent while a session it started is not
archived and no lock blocks automatic archiving — while `needs_decision` or open items leave it running, and that items
that are the parent's to carry out go in `owner_items`, not `open_items`; that a coordinator with a parent keeps its
child sessions and goes on driving them with `open_session` and the tools that go with it, and that any other can no
longer start or drive sessions, with the list of the Octoboard tools it has left, and that any pages it pushed to the
report panel were withdrawn with the tools for them; what became of its summary as its first report; and not to call
`bind_to_session` again. The first report is one of:

- delivered to the owner;
- queued, the owner being unable to take a message right now, and delivered as soon as it can (see "Messages held until
  a session can take them" in `docs/product/message-delivery.md`);
- written into the owner's input but not sent to its conversation by the owner's agent, so the owner has not read it and
  the user has been told to check the owner (see "A message written but not sent" in
  `docs/product/message-delivery.md`);
- kept for the owner, interrupted by then, and delivered once it is resumed (see "Reports and notices for an interrupted
  owner" in `docs/product/reporting-to-owners.md`);
- possibly delivered already: the owner is a Codex session whose private app server may have taken it without confirming it (see
  "A message whose acceptance is uncertain" in `docs/product/message-delivery.md`). It will not be sent again, and it
  counts as the caller's report for this turn, so the caller is told not to report it again.

Every outcome but the first tells the caller not to send it again. Once the caller is bound, the binding stands: a
summary that could not be delivered is reported in the note, with the reason, and the caller is told to send it with
`report` itself.

## When a binding changes while a session runs

A session's role description is written when it launches, from who it reports to then, and two of the agents keep what
a conversation was first given on every resume (see "What is injected on every launch" in
`docs/product/launching-agents.md`). So a change of owner is told to the session in prose instead — in the message a
transfer, a release, a handoff or the user's bind writes into it, or in the result of its own `bind_to_session` call, or, for a session
that was not running, at its next launch (see "A change of owner told at the next launch" below) — and its role
description says that what Octoboard tells it of a later change replaces what it says of its owner.

The tools follow the binding as it stands. Octoboard checks every call against it, so a tool the session no longer has
is refused even where its agent still lists it. The session's tool list itself is updated with the answer to its next
call of any Octoboard tool, and its agent is told the list has changed (the MCP `tools/list_changed` notice); whether an
agent reads the list again on that notice is the agent's own. A call to a tool the session has gained, made before its
list shows it, is still taken to Octoboard, which decides it by the binding as it stands, and its answer brings the list
up to date. An agent that checks a tool's name against the last list it received may refuse such a call itself before it
is made, so the message telling a session it was released has it call `get_session` once with no arguments first (see
"Releasing a session from its owner" above). Only two changes take tools away — setting a project coordinator as parent,
and transferring a coordinator to a project parent — and they leave the worker's set: `report`, the reads every session
has (see `docs/product/what-every-session-reads.md`), `inform_session`, `get_project`, `request_session` and
`request_resume_session`. Losing the report panel tools withdraws the pages the session pushed (see "When a session
becomes a worker" in `docs/product/report-panel.md`). A release makes a worker an independent coordinator and gives it
the coordinator's tools.

## A change of owner told at the next launch

A session whose owner changes — by a release, a `transfer_session`, a bind by the user (see "Binding a session from
the window" above), or a handoff that moves the sessions of the original (see "Who is told" in
`docs/product/handing-off-sessions.md`) — while it has no process running, or whose message about the change could not
be written, is **owed a notice** of it. A message Codex may have taken without confirming it leaves no
notice owed, since it may have arrived (see "A message whose acceptance is uncertain" in
`docs/product/message-delivery.md`). The notice is kept with the session, across a restart of Octoboard, and is not part
of the session record clients read.

It is delivered when the session's process is next started — a resume, a reopen, or any other relaunch, such as one for
a switch of account — ahead of the launch's own instruction, in the same text as that instruction where there is one (an
owner's `resume_session` text, say), the notice first and the instruction, with its own header where it has one (see
"A parent session's instruction" in `docs/product/message-headers.md`), after a blank line: a Claude Code session
resuming a conversation has it in its launch prompt, any other session as a message delivered once it can take one (see
"Messages held until a session can take them" in `docs/product/message-delivery.md`). Where it stands among the
information kept for an interrupted session is in "Information for an interrupted session" in
`docs/product/information-between-sessions.md`.

The notice is built at delivery, from the binding as it stands then, so a later change replaces an earlier one still
owed and several changes end in one notice. A session that has an owner is told that its owner changed while it was not
running, which session its owner is now, that it takes work only from it or from the user typing in its terminal and
reports to it with `report`, and that this replaces what it was told of its owner when it was started; one with the
worker role is also told it can no longer start or drive sessions, with the list of the Octoboard tools it has, and that
any pages it pushed to the report panel were withdrawn with the tools for them. Every session that has an owner is then
told what ending a round does under a parent: `done` with no open items archives it — for a coordinator, refused while
a session it started is not archived — while `needs_decision` or open items leave it running, and items that are the
parent's to carry out go in `owner_items`, not `open_items`. A session with no owner is told what a released session is
told (see "Releasing a session from its owner" above), naming the former parent session of the
release that left it independent — by kind, id and title, or as the session `id` when that session's record is gone by
the time the notice is told — with that release's parting note where it was made with one, as long as that release is
still the latest change of the session's owner: a later change of owner — the session being bound to an owner, say —
drops the former owner and the note, and those kept for a message that could not be written are kept only while the
session is still independent.

The notice, and the former owner and any note kept with it, is no longer owed once the launch has started the session's
process. A launch that fails leaves it owed for the next one, so a session may be told of a change twice, but never not
at all.
