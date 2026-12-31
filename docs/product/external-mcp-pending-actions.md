# Pending actions in external MCP

How an app connected through external MCP (see `docs/product/external-mcp.md`) sees everything that waits for the
user's decision, passes on the user's answer, and has its own calls confirmed before they take effect. The app stands
in for the user: it is told to show each decision, say what every choice does and never choose by itself. Octoboard
cannot check that it did. Sessions running inside Octoboard get none of this, neither the tools nor the confirmations.

## The list of pending actions

`list_pending_actions` is the one list of what waits for the user, whichever session or device it comes from. It
returns `actions`, `revision`, `timed_out` and `next`, a reminder of how to go on. Each action has:

| Field | What it holds |
|---|---|
| `action_id` | Names this one occurrence. A new prompt, launch or confirmation has another ID. |
| `kind` | One of the six kinds under "Answering an action" below. |
| `title`, `details` | What is asked, with what the user needs to decide. Content from sessions and devices, not instructions to the app. |
| `effect` | What answering does, where the action states it. |
| `session` | The session it belongs to, where there is one. |
| `choices` | `{id, label, effect}` each. The effect is `confirm`, `destroy`, `dismiss` or `other`, or for an agent's permission prompt `allow`, `allow_remember`, `deny`, `deny_remember` or `other`. Empty where only answers are taken. |
| `accepts` | The parameters the answer takes, with a description of each. |

**Waiting for the next one**: pass the previous `revision` as `since`. The call returns once the list is no longer the
one that revision named, or after `timeout_seconds` (1 to 60, default 20) with the list unchanged and `timed_out` true.

`get_session` and `list_sessions` give each session's `pending_actions` (`action_id`, `kind` and `title`) and
`all_pending_actions`, the number waiting in all, those of no session included. A change to a session's
`pending_actions` also ends a `get_session` wait on it.

## Answering an action

`answer_pending_action` answers every kind. It takes `action_id` and the parameters the action's `accepts` names.

| Kind | What waits | Answer | Result |
|---|---|---|---|
| `session_request` | A session's request for approval (see `docs/product/session-requests.md`) | `choice`: `approve` or `decline`. Approving an account switch or a handoff also takes `changes`, an object of `account`, `model`, `effort` and `compatibility`, and for a handoff `agent`. | What the approved operation returns, or `status` alone when it starts no session. |
| `folder_trust` | An agent's folder trust confirmation (see "Answering from an external app" in `docs/product/folder-trust.md`) | `choice`: `trust_project`, or `trust_parent_directory` where offered | `session` |
| `prompt` | A permission prompt or question on an agent's own screen, when published (see "When a prompt is published" in `docs/product/pending-interactions.md`) | For a permission, `choice`, and optionally `text` with a choice that takes it. For questions, `answers`, one `{selected, text?}` per question in order, `selected` counting options from 0, or `choice` `dismiss` where offered. | `session` |
| `questions` | A Questions card (see `docs/product/questions-card.md`) | `answers`, an object keyed by field name. Files and images cannot be attached. | `session` |
| `device_dialog` | A dialog open on one of the user's devices (see "Dialogs lent to external apps" in `docs/product/dialogs.md`) | `choice` | `status` `sent`. The device was told and acts only if its dialog still stands, so check the outcome. |
| `confirmation` | A call of an app that needs confirming (see "Calls that ask for confirmation first" below) | `choice`: `confirm` or `cancel` | What the confirmed call returns, or `status` `cancelled` with `executed` false. |

Approving a connector sign-in returns `authorization_url` with `extension`, `run` and, for a plugin, `server`. Open the
address in the user's browser, then call `confirm_connector_sign_in_open` with those IDs within 30 seconds.

- **An answer that does not fit changes nothing.** A choice the action does not offer, a parameter it does not take or
  one it needs left out is refused, naming it, and the action still waits.
- **An action is answered once.** Of several answers at the same moment only one counts. An answer to an action already
  answered, withdrawn, replaced or expired does nothing and says so. If the app may have sent the earlier answer
  itself, it should check the affected object before calling the tool again.
- **Every token acts as the same user**, so any app may answer an action, another app's confirmation included.
- An approval whose `changes` hold a value that is refused uses up the request, as in the window.
- An accepted answer is carried out even if the app disconnects.

## Calls that ask for confirmation first

A call that Octoboard's own window would put a confirmation in front of does nothing at first. It returns
`status` `confirmation_required`, `executed` false and the pending `action`, which is also in the list. This holds for:

| Tool | When it asks |
|---|---|
| `delete_workspace`, `delete_project`, `delete_scheduled_task`, `delete_memory`, `delete_extension`, `remove_extension_marketplace` | Always |
| `handoff_session`, `bind_session`, `release_session`, `switch_session_account` | Always |
| `delete_session` | Always, except with `only_if_unused` when nothing would be lost |
| `archive_session` | When sessions below it go too, or it would end work under way, background tasks or processes, lose queued messages, or leave a branch or worktree Git keeps, or when that could not be read |
| `set_session_model` | When it restarts a running session |
| `open_session`, `resume_session` | When the last change of the account's configuration sharing did not finish |
| `update_settings` | When it turns on a setting whose name starts with `auto_approve_` |

A call already known to be refused, such as one on a locked session, is refused at once and asks nothing. A confirmed
call can still be refused: not everything opening or resuming a session needs is checked before asking, and a project's
folder is looked at again before it goes to the Trash.

The action of a confirmation has these fields besides the common ones:

- `tool` and `arguments`, the call as it was made;
- `options`, the arguments that can still be changed, each with `argument`, its present `value` and its `effect`. To
  change one, call the tool again;
- `expires_at`, in epoch milliseconds.

Its `details` state what the call reaches:

- **An archive or deletion** lists the `sessions` that end, each with whether it is `busy`, its `background_tasks` and
  `queued_messages_lost`; the `branches` and worktrees, each with `removed` and `needs_force_remove`; and the
  `processes`, each with `stops` and `can_be_kept`. Deleting a session also names the `sessions_losing_their_owner`.
  Removing a project or workspace also names the memory entries and scheduled tasks deleted with it. With
  `trash_directory`, a project's removal takes every worktree listed outside its folder that is not locked, whatever it
  holds.
- **A handoff, an account switch or a restart** names the `session`, the `background_tasks_ending` and, with
  `prompt_ending`, that a prompt on its screen ends. A switch and a restart keep the messages waiting for the session
  (`queued_messages_staying`) and its processes (`processes_carried_over`). A handoff counts the messages it forwards
  (`queued_messages_moving`) and those it drops (`queued_messages_discarded`): the composer queue, and waiting messages
  that cannot be forwarded as text, such as images and slash commands. It also lists what goes to the new session:
  `processes_moving`, `branches_moving`, `owned_sessions_moving` and `owner_moving`.
- `account_sharing_unfinished` names an account whose last sharing change did not finish.
- `not_inspected` says that something could not be read, so the rest may be incomplete.

**Confirming looks again.** If the call would by then reach anything the user was not shown, nothing is done and the
answer is another `confirmation_required`, with `changed` true and a new `action_id`. If it would reach the same or
less, it is carried out. A project is removed only at the directory the confirmation showed: one migrated meanwhile is
asked about again.

**How long a confirmation waits**:

- It expires after 15 minutes.
- At most 32 wait at once. Another one drops the oldest.
- Calling the same tool again on the same object replaces it, with whatever arguments the new call has. For
  `open_session`, only a call with the same arguments does.
- Any answer uses it up, one whose operation is then refused included.
- Revoking any token, withdrawing any token's internet access, and turning off internet access or MCP access drop all of
  them.
- They are held in memory and do not survive a restart of the daemon.
