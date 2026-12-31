# Session requests

A **session request** is a session's `request_session` call asking the user to start a session that has **no owner**:
it reports to the user, and neither the caller nor the caller's owner drives it (see "Which sessions an owner drives"
in `docs/product/hub-orchestration.md`). It can be a project session in any project of any workspace, or a hub
session. A session the caller wants to drive itself is one its `open_session` starts, which needs no approval; a
request is for a session that should be nobody's, or for one in a place `open_session` does not reach.

A session's `request_resume_session` call is a session request too, asking the user to resume a conversation by its id
(see `docs/product/requests-to-resume-a-conversation.md`), and so is a project session's `claim_branches` call, asking
the user to make it the responsible session of branches no session is working on (see
`docs/product/claiming-branches.md`). The three share the approval, automatic approval (each under a setting of its
own), the wait, the ways a request ends, the rule of one request per session and the outcome message, which this doc
describes; the rest of it is `request_session`'s.

An owner's `switch_session_account` and `handoff_session` calls are session requests as well, while **Automatically
approve account switches** and **Automatically approve handoffs** respectively are off: the switch or the handoff is
made only once the user approves it, in a form that lets them change what the call asked for (see "The user's approval
of an owner's switch" in `docs/product/switching-session-accounts.md` and "The user's approval of an owner's handoff" in
`docs/product/handing-off-sessions.md`). They share the wait, the ways a request ends, the outcome message and how the
dialog behaves, as this doc describes them; what it says of the session an approval starts, its brief and the branches
it is handed does not apply to them.

A hub session's or project coordinator's call of a scheduled task tool that writes — `create_scheduled_task`,
`update_scheduled_task`, `set_scheduled_task_enabled`, `delete_scheduled_task` or `run_scheduled_task` — is a session
request too, while **Automatically approve scheduled task changes** is off: the change is made only once the user
approves it, in a plain confirmation with nothing to change (see "The user's approval of a session's task change" and
"The confirmation of a task change" in `docs/product/scheduled-tasks.md`). It shares the wait, the ways a request ends,
the outcome message and how the dialog behaves, as this doc describes them; what it says of the session an approval
starts, its brief and the branches it is handed does not apply to it.

A hub session's call of a skill and plugin tool that writes — `add_extension_marketplace`,
`remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`,
`set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules`, `create_connector`,
`update_connector` or `update_plugin_server` — is a session request in the same way, while **Automatically approve skill, plugin and connector changes** is off (see "The user's approval of a change"
and "The confirmation of a change" in `docs/product/skill-and-plugin-tools.md`). It shares the wait, the ways a request
ends, the outcome message and how the dialog behaves; what this doc says of the session an approval starts, its brief
and the branches it is handed does not apply to it.

A hub session's `migrate_project` request always needs explicit approval. Inspection alone creates no
request. See "Requesting a migration from a hub session" in `docs/product/migrating-projects.md`.

A hub session's `sign_in_connector` request always needs the user's approval. The sign-in then continues in the
browser (see "Requesting an OAuth sign-in" in `docs/product/skill-and-plugin-tools.md`).

**The user's confirmation is enforced by Octoboard, not by a prompt.** Nothing is started, resumed, claimed, switched,
handed off or changed on the call alone: the call waits while the user is asked, and only the user's approval acts — or the
user's standing approval, where they have chosen to have requests of that kind approved automatically (see "Approving
requests automatically" below).

## Who is offered the tool

Every session is offered `request_session`: hub sessions and project coordinators and workers, regardless of
reporting relationship. The role description of every project session and the hub session's
instruction file describe it.

## Continuing work in another session

The hub session's instructions and every project session's role description give the agent these rules:

- A request to pass its current work on to the next session, open another session to continue it, or request a peer
  defaults to `request_session`. The peer reports directly to the user. The brief carries progress, remaining work
  and necessary context; `branches` names the branches the caller is responsible for that the peer should take over.
- A request to leave notes for the next session and finish, or permission to end without asking for a successor, means
  leaving the notes and ending work, without creating or transferring sessions or continuing work in the background.
- `open_session` is for a recipient the caller should keep directing and receiving reports from. `handoff_session`
  replaces an existing session the caller owns; it does not pass the caller's own work on to a peer. Only a session
  launched with those tools — a hub session or a project coordinator, whether or not it has a hub parent — is
  given this rule; a worker is not, and its text names neither tool.
- Instructions to persist until completion, permission to act without approval and earlier permission to delegate
  do not override the user's intent to continue in another session, or to end. If the agent cannot distinguish a peer
  request, notes followed by ending, and — for a session given the rule above — a child session it should direct, it
  must ask the user before acting.

These are instructions for the agent, not intent detection enforced by Octoboard. The confirmation described above
still controls whether a `request_session` call starts anything.

## The call

| Argument | Required | Contents |
|---|---|---|
| `kind` | yes | `project` for a session in a project, `hub` for a hub session. No other value is accepted. |
| `project` | no | For `project`: the project, by id in any workspace, or by a name that is unambiguous among the caller's own workspace's projects, else among every workspace's. Defaults to a project session's own project; a hub session has to give it. Refused with `kind: hub`. |
| `workspace` | no | For `hub`: the workspace, by id or by an unambiguous name. Defaults to the caller's own workspace. Refused with `kind: project`, whose session is in its project's workspace. |
| `brief` | yes | The task, as `open_session`'s brief (see "Handing out a task: the brief" in `docs/product/hub-orchestration.md`). |
| `title` | no | The new session's name, as `open_session` takes it: left out or blank, it is titled from its goal (see "Naming the sessions a session starts" in `docs/product/hub-orchestration.md`). |
| `agent`, `account`, `model`, `effort`, `compatibility` | no | The new session's agent, account, model, reasoning effort and compatibility switches, exactly as `open_session` takes them (see "The hub session's tools" in `docs/product/hub-orchestration.md`); `account` is read among the accounts of the agent the new session will run. Left out, `agent` and `account` are settled as "The agent and account of a session a session starts" in `docs/product/hub-orchestration.md` describes, in the caller's own workspace and in another: a left-out account is one of that agent's, and the session never moves to another agent. |
| `branches` | no | For `project`: local branches, by name, to transfer to the new session (see "Transferring branches" below). Left out, or an empty list, the request transfers nothing and behaves as one without it. |

**A request that could never be carried out is refused before the user is asked**, with the reason in prose and no
dialog shown: whatever `open_session` would refuse for the same brief and overrides — a missing brief or a blank goal,
an unknown agent or account, an account of another agent, an agent determined unavailable on this machine (never while
that determination is still pending), an agent that is not added, an account that is turned off or that is not logged
in (an account whose quota is used up is not refused; see "When the agent or the account cannot open a session" in
`docs/product/opening-sessions.md`), a model or effort the agent does not offer, a compatibility switch the agent does
not declare — and a `kind` that is neither value, a
`project` or `workspace` given for the other kind, a project or workspace that does not exist, a name that names more than
one, a hub session asking for a project session without naming the project, and `branches` the request cannot
transfer (see "Transferring branches" below).

## Approving requests automatically

Seven kinds of requests have application settings, all **off by default** and independent of one
another: **Automatically approve session requests** for `request_session`, **Automatically approve resume requests**
for `request_resume_session`, **Automatically approve branch claims** for `claim_branches`, **Automatically approve
skill, plugin and connector changes** for a hub session's library changes, **Automatically approve
account switches** for an owner's `switch_session_account`,
**Automatically approve handoffs** for an owner's `handoff_session`, and **Automatically approve scheduled task
changes** for the scheduled task tools that write (see the sections of the same names in
`docs/product/agent-behavior-settings.md`).
While a `request_session`, `request_resume_session` or `claim_branches` call's own setting is on, the call, once it
passes every check
made before the user is asked, is **approved at once**, without asking:

- **No one is asked.** No confirmation dialog is shown in any window, the session does not read *waiting for the user*
  and raises no hand, and no notification is fired. The call does not wait for an answer, so nothing in "Waiting for
  the answer" below applies to it: it returns once the approval has been carried out.
- **The approval is carried out exactly as an approval from the dialog** (see "On approval" below): the session is
  started as `open_session` would start it, with no owner, the branches the request named are transferred, the call
  returns the same result and the same outcome message is written into the caller's session. The only difference in
  what is said is who approved: the paragraph opening the new session's prompt, and the result's note, say the request
  was approved automatically under the user's setting to approve session requests without asking, rather than by the
  user; for a `request_resume_session` the note names the user's setting to approve resume requests without asking,
  and for a `claim_branches` the user's setting to approve claims on branches without asking.
  An automatic approval that cannot be carried out fails as described in "When an approval cannot be carried out"
  below. A `request_resume_session` approved this way reopens, resumes or opens what its approval from the dialog
  would, archived owners included (see "On approval" in `docs/product/requests-to-resume-a-conversation.md`), and a
  `claim_branches` claims what its approval from the dialog would (see "On approval" in
  `docs/product/claiming-branches.md`).
- **The call's setting is read once, when the call is made.** A request already waiting in its dialog when its setting
  is turned on stays there, waiting for the user's answer; turning the setting off does not stop an automatic approval
  already being carried out.
- **The rules on one request per session still hold** (see "How a request ends" below): an automatic request takes
  the place of a request the same session has waiting, which is withdrawn — its dialog closes and the hand comes down —
  and a call made while an approval of the same session's earlier request is being carried out is refused.
- **Carrying the approval out does not depend on the call.** Once the call is approved, cancelling it — the user
  pressing Escape in the agent mid-call, the agent cancelling the call over MCP, or the call's connection to the
  daemon dropping — does not stop it: the session is still started or brought back, the branches still transferred or
  claimed, and the outcome message still reaches the caller's session.

**A switch, a handoff, a scheduled task change or a skill and plugin change under its setting is not a request at
all.** While **Automatically approve account switches** is on, an owner's `switch_session_account` call makes the switch
at once; while **Automatically approve handoffs** is on, its `handoff_session` call makes the handoff at once; while
**Automatically approve scheduled task changes** is on, a scheduled task tool that writes makes its change at once; and
while **Automatically approve skill, plugin and connector changes** is on, a skill and plugin tool that writes makes its change at
once:
no dialog is shown, the caller raises no hand, no notification is fired, and the call does not wait for an answer. What
the switch, handoff or change refuses is refused at that moment (see "When a switch fails" in
`docs/product/switching-session-accounts.md`, "What can be handed off" in `docs/product/handing-off-sessions.md` and
"Saving a task" in `docs/product/scheduled-tasks.md`). The result is
the tool's own and says nothing of an approval. The setting is read once, when the call is made, and a request the
caller has waiting to make the same change — to switch the same session's account, to hand the same session off, or to
make a change of the same tool to the same task, or to the same skill, plugin or marketplace — is withdrawn first. Once the call has started the switch, the handoff
or the change, cancelling the call does not stop it; when the call is gone by the time it ends, what was done, or why it
could not be done, is written into the caller's session as the outcome message is (see "The outcome message" below).

Each tool's description tells the agent that the call waits for the user's answer unless the user has chosen to have
such requests approved automatically, in which case the call does not wait; for `request_session`,
`request_resume_session` and `claim_branches` the result then says so.

An agent can neither read nor change any of the seven settings through the settings tools (see "Application settings:
`get_settings` and `update_settings`" in `docs/product/agent-settings-tools.md`), so a session cannot approve its own
requests. Besides Settings, the only other way any of them changes is an import of a configuration document that
carries the Agent behavior section, when the user asks to apply that section, whose review says beforehand when the document
would turn one on (see "The application settings an export carries" in
`docs/product/settings-in-a-configuration.md`).

## Waiting for the answer

The call **waits for the user's answer for up to 8 minutes**. The limit is Octoboard's own, the same for every agent,
and lies below the 10 minutes within which Octoboard forwards any tool call from the session to the daemon, leaving room
for an approval given at the last moment to be carried out. A call of any tool that those 10 minutes end gets a tool
error saying Octoboard did not answer in time, that the call may still finish in Octoboard, and to check what it was to
do before calling again. Octoboard does not obey an agent's own time limit on a tool call; where the agent has one,
Octoboard sets it above Octoboard's own instead (see below).

**While the call waits, the session reads *waiting for the user*.** The hand goes up as the call starts waiting and
comes down as the request ends — when the user answers, and equally when the request times out or is withdrawn; a
request that takes an earlier one's place continues the same wait. It is the ordinary raised hand throughout: shown
wherever a hand is shown, counted in the rail's waiting count and firing the same system notification as any other (see
"The raised hand" in `docs/product/session-statuses.md`). What answers it is the dialog, not the session's conversation view, so
unlike a hand the agent itself raised it holds nothing back: a message addressed to the session is still accepted rather
than queued (see "Messages held until a session can take them" in `docs/product/message-delivery.md`).

Once the request has ended, the session's status follows its own agent again, from wherever the agent was last seen to
be while the hand was up — *working* where it is still in the turn that made the call, or where a prompt of its own
that Octoboard published left the screen during the wait (see "When the prompt leaves the screen" in
`docs/product/pending-interactions.md`), at its prompt where it has since reported itself there, or where a Claude Code
prompt declined during the wait left it (see "Declining a Claude Code prompt or question" in
`docs/product/turns-hooks-do-not-report.md`). That is also where the session is
left when no further event from the agent arrives at all — as when a request times out after its agent gave up on the
call.

Claude Code (observed on 2.1.295) moves an MCP tool call that is still running after 120 seconds to the background:
its turn ends with the call still waiting, and the call's result reaches it later as the background task's
notification. None of that moves the session out of *waiting for the user* while the request is waiting.

**Codex and Grok Build each have a time limit of their own on an MCP tool call, and for a session Octoboard starts that
limit is set above Octoboard's own when the session launches**, so the call is never what gives up first (see
`docs/product/per-agent-launch-specifics.md`). It is set because the two agents end an abandoned call differently, and
only one of the two endings leaves the request alive:

- **Codex sends nothing at all** when it gives up — no cancellation, no end of the connection, no frame of any kind.
  Octoboard is left unaware, and nothing about the request changes: the dialog stays up, the request goes on waiting,
  and an approval given after that point is still carried out in full. All the caller loses is the call's result,
  which the outcome written into its session as a message covers (see "The outcome message" below).
- **Grok Build cancels the call over MCP**, which withdraws the request like any other cancellation (see "How a request
  ends" below): the dialog closes with nothing started, and an approval given after that point starts nothing. The
  limit Octoboard sets is what keeps Octoboard's 8 minutes, and not Grok Build's own limit, deciding when the wait
  ends.

**A Codex session is not held silent while its call waits.** For as long as the request is waiting, that session goes on
taking short turns of its own, one after another at its own interval, each saying only that the tool is still running.
So a request left on the dialog until the 8 minutes run out costs that session several such turns — tokens on its
account, and activity in its conversation view — and none of them answers the request or shortens the wait.

**A Grok Build session is held silent.** Between the turn that makes the call and the turn that carries its outcome it
takes no turns of its own and spends no tokens, however long the request waits, so a request left on the dialog until
the 8 minutes run out costs that session nothing.

## How a request ends

A request is held by the daemon, in memory only, until one of the following happens. Each closes its dialog in every
connected window. An external app can approve or refuse it for the user (see "Answering an action" in
`docs/product/external-mcp-pending-actions.md`), which ends it the same way.

| Ending | What the call returns | What changes |
|---|---|---|
| The user approves | The result described under "On approval" below; for `request_resume_session`, under "On approval" in `docs/product/requests-to-resume-a-conversation.md`; for `claim_branches`, under "On approval" in `docs/product/claiming-branches.md`; for a switch, a handoff, a scheduled task change or a skill and plugin change, the tool's own result (see "Switching from an owner's tool" in `docs/product/switching-session-accounts.md`, "Handing off from an owner's tool" in `docs/product/handing-off-sessions.md`, "Changing tasks from a session" in `docs/product/scheduled-tasks.md` and "Changing the library" in `docs/product/skill-and-plugin-tools.md`). | The session is started, brought back, switched or handed off, the branches claimed, the task created, changed, turned on or off, deleted or run, the skill and plugin change made, or the requested OAuth sign-in started (see "Requesting an OAuth sign-in" in `docs/product/skill-and-plugin-tools.md`). |
| The user refuses — the **Refuse** button, Escape or the dialog's close button | A tool error in fixed prose saying the user refused the request and nothing was started (for `request_resume_session`, nothing was resumed); it ends by telling the agent not to ask again unless the user tells it to, to tell the user in its terminal what it wanted the session for, and to follow the user's direction on continuing its own work or leaving notes for the next session and ending. For a switch, a handoff, a claim on branches, a scheduled task change or a skill and plugin change it says that nothing was changed (for `claim_branches`, that nothing was claimed; for `run_scheduled_task`, that the task was not run), and ends by telling the agent not to ask again unless the user tells it to, to tell the user in its terminal why it wanted the change, and to follow their direction on what to do instead. | Nothing. |
| Nobody answers within the time limit | A tool error of the same shape, saying the user did not respond within the limit. | Nothing. |
| The request is withdrawn | A tool error saying the request was withdrawn before the user answered and nothing was started (nothing resumed, nothing claimed, nothing changed, or the task not run, for the other tools), where the call is still there to receive it. | Nothing. |

For a directory migration the approval result is described in "Requesting a migration from a hub session"
in `docs/product/migrating-projects.md`. A request that ends without approval tells the caller the migration
was not completed. The user is not asked for a reason when refusing.

A request is **withdrawn** on the signals Octoboard sees for every agent alike:

- the caller's process ends — it is interrupted, archived, deleted or exits;
- the call's connection to the daemon is dropped;
- the agent cancels the call over MCP, which gets it a tool error saying the call was cancelled. This holds for
  `request_session`, `request_resume_session`, `claim_branches`, `migrate_project`, `switch_session_account`, `handoff_session`, `sign_in_connector`,
  the scheduled task tools that write and the skill and plugin tools that write only. A switch, a handoff, a scheduled task
  change or a skill and plugin change made without asking is left to finish (see
  "Approving requests automatically" above), and so is a call of any
  other Octoboard tool, cancelled or not, even when its connection to the daemon goes part-way, as when the agent's
  process exits mid-call: an `open_session` that opened its session still transfers its branches, a `report` already
  delivered still goes on to archive its session where it would (`set_session_model` sees to its own end, see "Changing
  a session's model and effort" in `docs/product/model-and-reasoning-effort.md`);
- the same session makes another request that takes its place (see below).

**A session has at most one request for a session waiting**, of any of `request_session`, `request_resume_session` and
`claim_branches`.
A new one takes the place of the one the session already has waiting, which is withdrawn; the hand stays up through the
change. A request to switch a session's account takes the place only of the caller's waiting request to switch that same
session, and a request to hand a session off only of its waiting request to hand that same session off: an owner can
have a request for a session and several switches and handoffs, each of a session of its own, waiting at once, each
shown in its own dialog. Which waiting request a scheduled task change takes the place of is in "The user's approval of
a session's task change" in `docs/product/scheduled-tasks.md`, and which one a skill and plugin change takes the place
of is in "The user's approval of a change" in `docs/product/skill-and-plugin-tools.md`; a request for a session, a
switch, a handoff, a scheduled task change and a skill and plugin change never take one another's place.
A migration request replaces only the same hub session's pending migration for the same project.

A request made while an approval of a request it would take the place of — from the dialog or automatic — is being
carried out is refused, saying the earlier request has just been approved and is being carried out, and that its
outcome will arrive in the session's conversation view as a message.

Nothing about a request is persisted. A daemon that ends fails every call still waiting on it, even for a session
whose process runs on in its process holder (see "Session helpers and the holder" in
`docs/product/process-holders.md`), so a daemon restart leaves no call waiting.

## On approval

Once the user approves, the dialog closes everywhere at once, and then — as for an automatic approval, which has no
dialog (see "Approving requests automatically" above):

1. **The session is started where the request named, exactly as `open_session` would start it** with the same brief and
   overrides: named by the request's `title`, else titled from its goal, on the agent and account the call named or
   defaulted to when the call was made, the other overrides applied, listed as *starting* until its launch settles,
   and its folder-trust confirmation handled the same way (see "Handing out a task: the brief", "Naming the sessions a
   session starts" and    "The agent and account of a session a session starts" in `docs/product/hub-orchestration.md`).
   A hub session is    started in the named workspace, with that workspace's badge colour assigned as for any hub
   session. The approval is    answered only once the launch has settled, with the launch's own refusal when it fails
   (see "Starting the session" in    `docs/product/opening-sessions.md`).
2. **It has no owner.** A project session is an ordinary independent project session, which the user owns and which can
   start and drive sessions of its own project (see "Project coordinators' tools" in
   `docs/product/hub-orchestration.md`); a hub session is an ordinary hub session of its workspace.
3. **Its opening prompt says who asked for it.** The brief is preceded by a paragraph naming the requesting session by
   id and title, saying the session was started at that session's request with the user's approval — or, for an
   automatic approval, automatically under the user's setting to approve session requests without asking — that nobody
   owns it but the user, and that the requesting session is not its parent session and the two can only share information with
   each other. Where the request named branches, the paragraph also says the requesting session handed it those
   branches, naming each, with its target branch where one is recorded (see "Target branches and fork points" in
   `docs/product/revert-gate.md`), with the same approval, that it is now the session responsible for them and is to
   carry on the work on them. The paragraph is written when the request is made, so it names every branch the request
   named, whatever the move then finds.
4. **The branches the request named are transferred to it** once it has started (see "Transferring branches" below).
5. **The approval does not archive the caller.** It keeps running, and the approval does not count as a report.
   The result tells the caller to follow the user's direction on continuing its own work or ending after passing the
   work on. It does not own the new session, so `instruct_session`, `archive_session`, `resume_session` and the other
   tools that act on a session of the caller's own refuse it; `inform_session` reaches it (see
   `docs/product/information-between-sessions.md`), and `get_session` reads it, as it reads any session.

The call returns:

| Field | Contents |
|---|---|
| `session` | The new session's id. |
| `kind` | `project` or `hub`. |
| `agent` | The agent it runs. |
| `title` | Its title. |
| `workspace` | The workspace it is in. |
| `project` | The project it is in, or null for a hub session. |
| `note` | Prose telling the caller that the user approved — or, for an automatic approval, that Octoboard approved the request automatically because the user has chosen to have session requests approved without asking — and which session was started — its kind, id, title, agent and project or workspace; that it has no owner and reports to the user, not to the caller; that it is not the caller's to drive and the caller should follow the user's direction on continuing its own work or ending after the transfer; where the request named branches, what became of them (see "Transferring branches" below); that `inform_session` tells it something that touches its work, and, where the caller has `get_session`, that it reads it. Where the caller is independent, has `bind_to_session`, and could be bound to the new session under the rules a binding keeps, the note adds that `bind_to_session` with the new session as `owner` makes the caller one of its sessions — the way a project session comes to be driven by a hub session it asked for (see "Coordinators with a parent session" in `docs/product/hub-orchestration.md`). |

**No window follows the new session.** Approving selects nothing and changes no window's view or focus mode.

## Transferring branches

A request for a project session can hand the new session branches the requester is the **responsible session** of
(see "The responsible session" in `docs/product/branch-responsible-session.md`), so that the new session carries on
the work on them. Only the branches named in `branches` are transferred; nothing is inferred, so a request without
them transfers none, whichever branch the requester has checked out. The tool's description tells the agent to pass
`branches` when it is transferring the work on a branch it is responsible for, and to leave it out when it is only
working on whatever branch is checked out. A project session's `open_session` takes the same `branches`, for a session
the caller owns, without the user's approval (see "Transferring branches to a session the caller starts" in
`docs/product/branch-responsible-session.md`).

**What is refused before the user is asked**, with the reason in prose and no dialog shown, as any other refusal:

- `branches` that is not a list of strings, or that holds a blank name;
- any branch named for `kind: hub`;
- branches named for a project that is not in a git repository;
- a branch that is not the requester's to transfer in the repository of the project the new session would be in —
  it does not exist there, the requester's own git did not report creating it and it was not handed to it, or another
  session is responsible for it now. These are one refusal, which names the first such branch and says that only a
  branch the requester is responsible for can be transferred. A branch deleted and created again under the same name
  is another branch, which the requester was never responsible for.

Each name is taken with surrounding blanks trimmed, and a name given more than once is one branch. The records belong
to the repository, so a branch can be handed to a session of any project in the repository it was recorded in. In a
repository whose references are kept in reftable format, a record cannot be held against its branch's birth (see
"Where a branch has no responsible session" in `docs/product/branch-responsible-session.md`), so there a branch
deleted since the Git mode last listed the branches still passes the check, and so does one deleted and created again
under the same name while the first one's record stands. Elsewhere, a branch renamed since the Git mode last listed
the branches still has its record under its old name, so transferring it is refused, by either name, until the Git
mode lists the branches again and the record moves to the new name.

**Nothing moves until the request is approved.** A request refused, timed out or withdrawn leaves every branch with the
requester, and so does an approval that cannot be carried out.

**On approval, the session is started first, and only then do the branches move** to it: each moves only where the
requester is still its responsible session at that moment. The new session is then responsible for the branches that
moved, from the moment of the move, and the requester no longer is. A branch whose responsible session changed in the
meantime, or whose record has gone, is not transferred and stays as it was. A branch that moved carries the new
session's responsible-session badge in the Git mode from then on (see "The responsible-session badge" in
`docs/product/branch-responsible-session.md`).

**A move that cannot be recorded does not fail the approval**: the session is running by then, the call returns the
approval's result as usual, and the requester stays responsible for every branch it named.

The call's note, and the outcome message that repeats it (see "The outcome message" below), say what became of the
branches: those transferred, each named, now the new session's responsibility and no longer the caller's; those not
transferred, each named, because by then the caller was no longer responsible for them or they were gone, staying as
they were; or, where the move could not be recorded, that the transfer of the branches named could not be recorded and
the caller is still responsible for them.

## The outcome message

**An approval's outcome is also written into the caller's session as a message**, after the call's result, through
the delivery every message takes (see "Messages held until a session can take them" in
`docs/product/message-delivery.md`). It opens as a notice from Octoboard ("Message from Octoboard:", see
`docs/product/message-headers.md`) saying it concerns the caller's call that made the request, naming its tool —
`request_session`, `request_resume_session`, `claim_branches`, `switch_session_account`, `handoff_session`, a
scheduled task tool that writes, a skill and plugin tool that writes or `sign_in_connector` — then carries the same note
as the result, and says there is nothing more to do if the call already returned it. This is how a caller
whose agent gave up on the call by a time limit of its own, without any signal reaching Octoboard, still learns what
came of its request (see "Waiting for the answer" above).

No report is synthesised for the turn this message starts (see "When a session does not report" in
`docs/product/reporting-to-owners.md`). On every agent that turn is recognised by the prompt it opens with; only
when a turn starts without its prompt reaching Octoboard is the next turn to start the one spared a report instead, and
on an agent whose turn's prompt can arrive once the turn has started (Pi, where the two come by separate paths), the
first prompt to arrive is that turn's own, and it is the prompt that decides.

The turn in which Claude Code delivers the call's result after moving the call to the background, as described above,
is not spared: that turn is reported on as any other, whether the caller continues work or ends after passing the work
on.

## When an approval cannot be carried out

When an approval cannot be carried out, nothing is started and no branch is transferred, the call returns a tool
error saying the user approved but it could not be carried out, with the reason, and the window that approved shows
the reason in an error alert about the requesting session. For an automatic approval the error says instead that the
request was approved automatically but could not be carried out, and no window shows an alert. A switch or a handoff
the user approved that cannot be carried out leaves everything as a failed switch or handoff leaves it (see "When a
switch fails" in `docs/product/switching-session-accounts.md` and "When a handoff fails" in
`docs/product/handing-off-sessions.md`), and is answered the same way, the alert being about the requesting session;
so is a scheduled task change the user approved that cannot be carried out, which leaves the task as it was — because
the caller's process ended first, or because the change is refused when it is checked again (see "The user's approval
of a session's task change" in `docs/product/scheduled-tasks.md`); and so is a skill and plugin change the user
approved that cannot be carried out, which changes nothing.
For a `request_session` it is for one of these reasons (a `request_resume_session`'s, and the session its alert is
about, are in "When an approval cannot be carried out" in `docs/product/requests-to-resume-a-conversation.md`, and a
`claim_branches`' in "When an approval cannot be carried out" in `docs/product/claiming-branches.md`):

- the caller's process ended before the session could be started, which gives the same error as an approval after a
  withdrawal (see "The confirmation dialog" below);
- the session could not be launched — including any refusal opening it meets at that moment, such as an agent that has
  become unavailable, or been removed from the added agents, meanwhile, or an account that has been turned off or
  found not logged in meanwhile (an account whose quota has been used up meanwhile is not refused: the session opens on
  it).

## The confirmation dialog

For a `request_session`, a plain confirmation titled "Start a session?", with two buttons, **Refuse** and **Start
session**; what a `request_resume_session`'s says is in "The confirmation dialog" in
`docs/product/requests-to-resume-a-conversation.md`, what a `claim_branches`' says is in "The confirmation dialog" in
`docs/product/claiming-branches.md`, what a switch's and a handoff's say and let the user change is
in "The user's approval of an owner's switch" in `docs/product/switching-session-accounts.md` and "The user's approval
of an owner's handoff" in `docs/product/handing-off-sessions.md`, what a scheduled task change's says is in "The
confirmation of a task change" in `docs/product/scheduled-tasks.md`, and what a skill and plugin change's says is in
"The confirmation of a change" in `docs/product/skill-and-plugin-tools.md`.

On iOS, supported session requests use a sheet with buttons in its navigation bar. For connector sign-in and requests to
enable, disable or run a scheduled task, the question highlights each name separately. VoiceOver reads the question
as one sentence. Approving `sign_in_connector` opens the sign-in page in the in-app browser. To fit the available
space, buttons that reopen, resume, switch or hand off a session, add or remove
a marketplace, or change automatic updates show the verb alone, and VoiceOver reads the whole name. The sheet's
buttons cannot be used for half a second after the sheet appears, after the next request replaces the one answered,
or after the app returns from the background, so a tap meant for what was there before answers nothing. Any request
that arrives while a sheet or a confirmation outside one (restoring changes, merging a pull, unbinding or deleting
a session, deleting a workspace, closing a terminal) is open on the device's screen waits for it to close.

- **One sentence says who asks and for what.** It names the requesting session by its displayed name (see
  "Displayed names" in `docs/product/session-titles.md`; its id where the window does not know the session) and where
  that session lives — its project for a project session, plus its workspace only where that is not the workspace the new
  session would be in, since a request can come from any project or workspace; a requester in the very project the new
  session would be in, or one the window does not know, is named without either; then
  the agent the new session would run and where it would be — a project and that project's workspace, or, for a hub
  session, the workspace alone; and it ends saying the new session would report to the user. The workspace is so named
  once where both sessions share it. A project or workspace the window does not know is named by its id.
- **Where the request transfers branches, a second sentence names them**, saying they would be transferred to the new
  session. Each branch is shown as code, and they are joined as the window's language joins a list. With none, the
  dialog says only the first sentence.
- **The sentences hold nothing the agent wrote**: the dialog is the one place the user's approval is enforced, so they
  say only what Octoboard knows. The names of sessions, projects and workspaces in them are the ones the user gave, each
  shown as a name in the ordinary font rather than in quotation marks; the branches they name were each checked to be
  one the requester is responsible for before the user was asked. The brief is shown apart, folded away (see below):
  it is the brief as Octoboard renders it into the new session's opening prompt (see "Handing out a task: the brief" in
  `docs/product/hub-orchestration.md`), without the paragraph Octoboard puts before it.
- The text wraps anywhere, so a long unbroken title or branch name does not widen the dialog.

Every session request's dialog behaves as follows:

- **Text the agent wrote is shown only folded away, and only as written.** A request that carries text its agent wrote
  for the request shows it under what the dialog says, below a handoff's form, in a disclosure that is collapsed to
  begin with: "Brief written by the session" for a `request_session`, "Note written by the session" for a handoff whose
  call passed a note, "Prompt written by the session" for a scheduled task create and for an update that changes the
  task's prompt, where the prompt is not blank, and "Script written by the session", below that, for a scheduled task
  create or update that carries script text (see "The confirmation of a task change" in
  `docs/product/scheduled-tasks.md`). Opened, it shows the text exactly as the agent wrote it, as plain text — never as
  Markdown, and with no links — keeping its whitespace and wrapping long lines anywhere, in a block at most 40% of the
  window's height that scrolls within itself, with a button that copies the whole text. A request without such text — to resume a
  conversation or reopen a session, to claim branches, a switch, a handoff without a note, a request to turn a scheduled task on or off,
  delete it or run it, a skill and plugin change — has no disclosure.
- **Keyboard focus starts on the dialog itself** rather than on a button, for each request it shows, so Enter answers
  nothing until the user moves focus onto a control (see "Where keyboard focus starts in a confirmation" in
  `docs/product/dialogs.md`).
- **One dialog at a time.** Requests wait in one line, shown oldest first by when they were made, after any waiting
  folder-trust prompts (see "The trust dialog" in `docs/product/folder-trust.md`). A request already on screen stays
  there while it is waiting, whatever arrives — a trust prompt, or a request that sorts before it — and what arrived
  follows it.
- **Shown in every connected window**, and again whenever the application reloads its state (a connect, a reconnect, or
  catching up after falling behind) for every request still waiting.
- **The first answer from any window wins** and closes the dialog everywhere. The dialog closes as soon as the daemon
  takes the answer, before the session has started. An answer that arrives after another window's is ignored without
  a message.
- **An approval that comes too late** — the request was withdrawn or timed out — does nothing, and an error alert about
  the requesting session says it is no longer waiting for an answer, so its request was not carried out. A refusal that
  comes too late shows nothing.
- **A failed answer is titled for the answer.** Every error alert the window shows for an approval or a refusal that
  failed, the late approval above included, is titled "Could not approve the request" or "Could not refuse the
  request" (see "The error alert" in `docs/product/error-alerts.md`). A migration that succeeded but kept the
  original folder uses the migration title instead (see "Moving files and handling failures" in
  `docs/product/migrating-projects.md`).
- **A request the window cannot describe is not offered**: one asking for something this version of the application
  does not know, or lacking what its kind needs to be described. No dialog is shown for it, and its call ends when the
  wait runs out (see "Waiting for the answer" above).
