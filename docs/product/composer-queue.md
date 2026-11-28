# The composer queue

Each session that is not archived has a queue of the user's messages waiting to be sent into it. The daemon keeps it,
stores it and sends from it, and every client of the daemon sees the same queue — the desktop application's windows,
remote windows and browsers alike — so a message queued in one is seen, managed and sent in all of them, and a message
set to go once the agent is idle goes while no window is open. Messages are put on it from the message composer (see
`docs/product/message-composer.md`); the text a person is still writing is not on it, and stays in the client that
edits it.

A message leaves the queue through the session's own message delivery, exactly as a message the user sends does, so its
holds, draft preservation, reshaping and notices all apply to it unchanged (see `docs/product/message-delivery.md` and
`docs/product/slash-commands-and-image-messages.md`); the queue sits in front of it and adds no other way of writing
into a terminal.

A daemon that predates the queue sends none and refuses its requests with `unreadable_request`; the desktop
application's windows and a browser connected to one show neither the composer nor a queue, while the iOS app keeps a
composer that sends each message at once (see "In the iOS app" in `docs/product/message-composer.md`).

## Send modes

Every session has a **default send mode** for new messages, which the composer's When to send selector shows and sets:

| Mode | In the composer | What a new message does |
|---|---|---|
| `now` | Send now | goes to the session's message delivery at once (see "Sending a queued message now" below) |
| `when_idle` | When idle | joins the end of the queue and is sent by the daemon once the session is idle |
| `manual` | Manual | joins the end of the queue and waits there until the user sends it |

A session's default starts as `now`, is stored with the session and is the same in every client. A message waiting on
the queue is either `when_idle` or `manual`, which can be changed at any time; sending now is an action, never a mode a
message waits in.

**When idle**: once the session is idle (paused included), nothing holds its writes, and it waits on nobody, the daemon
sends the first `when_idle` message in queue order, and only that one: the next goes at the next idle. `manual`
messages are skipped and wait in place. The daemon uses the queue order and modes in effect when it takes the
message for delivery. Switching a message to Manual before then keeps it from going at that idle. A `when_idle`
message waits for a session with no process to be resumed and idle. It never resumes the session itself. After any
slash command from the queue is written
— sent now as well as sent by the daemon at an idle — which may start no turn (or one reported a moment late), the next
`when_idle` message waits until a turn has shown and the session is idle again, or until the session still reads idle
**5 seconds** after the command was written.

## Sending a queued message now

**Send now**, on a queued message or with the composer's Send now mode, hands the message to the session's message
delivery at once, whatever its mode and whatever the session's status, under delivery's own holds. A session with no
process is resumed (see `docs/product/archiving-and-resuming-sessions.md`), and the message is handed over once the
session can take one; a resumed session that ends again before it takes the message puts the message back, marked
**Refused** (the session is not running), with its mode kept. A send now refused at the hand-over — the session waits on
the user, say — leaves the message in its place, marked Refused with the reason and its mode kept. A send now that
leaves its message so marked raises no error alert: the row's mark carries the refusal, and screen readers hear its
reason once (see "The queue line" below). A send now refused before any hand-over — the message no longer on the
queue, or already being handed over — leaves nothing marked, and raises an error alert saying the message could not be
sent.

While a message is being handed over it can no longer be edited or have its mode changed (see "The queue line" below for
how its row shows it), and it can be withdrawn only while it waits for the session it resumes, or while delivery holds
it queued and has not written it; not while it is being handed over or written. Once written it leaves the queue. A
message delivery held and then dropped unwritten — the session's process ended, or a relaunch or a handoff took
delivery's queue — comes back as it was, waiting, with no mark and its mode kept.

## Messages waiting on the input box

A message Octoboard is to write into a session waits while the session's input box holds text that is not the message's,
or cannot be read (see "Draft preservation has a bounded wait" in `docs/product/draft-preservation.md`). None disappears
between being sent and arriving:

- **Every waiting message is an item** in the banner over the session's conversation view, the user's own and those
  another session or Octoboard sent alike, with why it waits and **Send now** (see "Messages waiting on the input box"
  in `docs/product/standing-session-notices.md`).
- **The user's own also keep their row** on the session's list of queued messages until they are written, those sent
  straight from the composer included, with the badge **Waiting for the input box** in place of the mode and nothing
  more: no reason, no time and no Send now, which are in the banner. They come first, in the order they are written in,
  and the rest of the queue follows in queue order. That order is delivery's, so a waiting row is not moved or dragged;
  it can still be withdrawn from its menu.
- **Messages that were never on the queue** — another session's instruction, report or information, Octoboard's own
  notices, and one the user sent by another way — are not on the list and not in its count. They cannot be edited,
  moved, transferred or withdrawn.
- **Short waits are not told.** A wait shorter than about two seconds, such as for a screen being drawn, is
  not in the banner, and the row of a message of the queue is busy as for any hand-over.
- **Held by something else.** While a dialog, a permission wait, a usage limit or another hold keeps the messages back,
  no wait on the box is told: a queue's message keeps its row without the badge. Of a queue the usage limit holds, only
  the messages that go past it are told of.
- **When the process ends** or the daemon restarts, a message of the queue is back on it as it was (see "Lifetime of the
  queue" below), and one on no queue follows the rules of `docs/product/message-delivery.md`; none is written twice.

## Messages that come back

A message the queue handed over is never lost silently, and never sent twice by itself:

- **Not delivered.** Where delivery reports the message as not carried out — the notices `message_not_sent`,
  `message_left_in_part`, `message_not_taken`, `message_not_delivered`, `message_diverted_by_view`,
  `message_cleared_after_cancel`, `message_given_back_unsent`, `message_dropped_at_cancel` and
  `message_maybe_dropped_at_cancel` about it, or `queued_messages_dropped` for one written only in part — the message
  comes back to its place in the queue, switched to Manual and marked **Not delivered** with that notice's reason. It
  counts as written: the agent may have taken it, or part of it, after all, so it is never sent again by itself and its
  files stay (see "Files of queued messages" below). Where it is left in the session's input box, whole or in part
  (`message_not_sent` with no submit key left to retry, `message_left_in_part`), what it left there is taken as the
  user's draft, which the next message written into the session stashes or clears out of its way rather than joining
  (see "A message written but not sent" in `docs/product/message-delivery.md`); the row's reason tells the user to
  remove it from the input box before sending the message again from the queue.
- **Taken out again.** Where the notice is later withdrawn because the agent reported taking the message, a message
  still as it came back — not withdrawn, edited or sent since — leaves the queue again:
  - a `message_not_sent` whose submit key is still to be retried is withdrawn by a prompt the agent reports after the
    message, and, once that retry has pressed its key, only by one that reads as the message's text. It takes out
    only the row of the message the notice was raised for: where another message's outcome has been noted since, no
    row is taken out, and the row stays Not delivered;
  - a message left in the input box whole (`message_not_sent` without `submit_retry`, or one whose retried submit key
    did not take) is taken out only by a report of a prompt with its text, within 10 minutes, as one that ran after
    all; so are `message_not_taken` and `message_not_delivered`;
  - a message left in the input box only in part (`message_left_in_part`) is never taken out by a prompt, since what
    the box sent was only that part.

  Known limits: a retried submit key that takes effect only after about three seconds, while the input box still
  shows the message, leaves its row Not delivered though the message went; and until the retry has pressed its key,
  prompts are matched to messages by their count rather than their text, so a prompt the user sends meanwhile counts
  as the message sent and takes its row out.
- **Refused by delivery.** A message delivery refuses once it holds it (`message_not_written`, `message_refused`,
  `command_not_recognised`, `command_not_found`), a send now included, comes back the same way, switched to Manual and
  marked **Refused**. So does one delivery refuses after it had written it once and queued it again (below).
- **Refused at the daemon's own send.** A message the daemon was sending at an idle that is refused stays waiting in its
  mode where the refusal may pass — the session waits on the user, shows its folder-trust confirmation or has no
  process, or the daemon is stopping — and is otherwise switched to Manual and marked Refused.

A message that delivery writes and then queues again under a new id of its own — one the agent cleared from the input box,
dropped or gave back at a cancel, or gave back unsent through its own server or channel (see "Messages held until a
session can take them" in `docs/product/message-delivery.md`) — is still the queue's: whatever becomes of it then, its
last give-back past the bound on writing it again included, brings it back to its row as above. The daemon follows the
latest 256 such messages; an outcome of one it no longer follows marks no row.

A message comes back to its row even when the queue already holds 100 messages (see "Lifetime of the queue" below).

**The row is where the user is told.** A notice about a message that it marked back on its row carries `queue: "back"`,
and the window raises no error alert for it: the row's mark, and the queue entry's count of marked rows (see "The queue
line" below), are its only presentation. A notice about a message the queue did not mark — a message sent otherwise
than from the queue, one the queue no longer remembers, one whose row came back for an earlier outcome, or one whose
outcome comes before the queue has noted the message handed over — carries no such tag and is shown as an error alert,
as is every notice in a window of an earlier build. The one notice that repeats an outcome its row already carries, the
second `message_not_sent` of a message whose submit-key retry ends without its key, is tagged too while the queue still
holds that row as it came back. `queued_messages_dropped` and `typing_blocked` always raise their alert, since they tell
of the session's input box and not only of the message.

Editing a message, changing its mode or sending it clears its mark.

## Files of queued messages

Before a queued message or an edit appears in the queue, the daemon copies its pasted images and uploaded files
from the session's scratch directory into its composer directory, `~/.octoboard/composer/<session id>/`, readable
by its owner alone. The message carries the copies' paths, which outlive the session's process. For a session with
no process, uploads go straight into the composer directory. A file named by its own path, such as one dropped in
the desktop application's main window, stays where it is.

The originals keep their names until the queue accepts the change, so another upload of the same name gets a
numbered name. On acceptance the daemon removes each original whose copy is still in place. On refusal it discards
the copy if the original is still at its path, ready for retry. If the original is gone, only a complete copy is
kept and the original path cannot be used to retry. Cancellation after copying with the outcome unknown leaves
both files alone. A later upload that reuses a name is never removed in place of the original.

- **Withdrawing a message, or an edit that drops a file from it**, deletes only the files that message's own queueing
  or edit copied in, and none of a message that was written already (one back as Not delivered), whose files the agent
  may still be reading.
- **The files of a sent message stay**, since the agent reads a file named by path whenever it gets to it; the
  directory goes when the session is deleted (see `~/.octoboard/composer/<session id>/` in
  `docs/product/files-octoboard-owns.md`).

The files of written answers to a question set (see "The answers message" in `docs/product/questions-card.md`) are
copied the same way and belong to no queued message. Delivery or queueing releases the originals. A definite failure
discards the copies where the originals still exist. If the answers may have been written, both paths stay, since
the agent may already have the copies.

## Transferring a queued message to another session

**Transfer to**, in a queued message's **Message actions** menu, is a submenu of the sessions the message can move to;
choosing one moves it there at once, with no confirmation. A message goes only to a session of its own level:

- a project session's message to another session of the same project;
- a console session's message to another console session of the same console.

The submenu lists every such session that is not archived — starting, running or interrupted alike, since each has a
queue — other than the message's own, in one list with no headings, the newest first by when it started. The list is
read as the menu opens. Each item shows the session's displayed title, fading where it is clipped, with its agent's
icon; its accessible name is the title followed by the agent with its account, so two sessions with the same title are
told apart. With no session to list, the submenu holds a single disabled item saying there are no sessions to transfer
to. While the message is being edited in this window's composer, **Transfer to** is a disabled item with no submenu.

The message leaves its session's queue and joins the end of the target's as a new message, with an id of its own and
the time of the transfer, keeping its segments, command and mode (When idle or Manual), waiting and with no mark: a message
back as Not delivered or Refused arrives unmarked. A When idle message goes at the target's idle, as one queued there
does. Its content is checked against the target's agent as a message queued there is. A message can be transferred
whenever it could be withdrawn (see "Sending a queued message now" above): one delivery holds queued and has not
written is taken back from delivery first.

Its images and files in the source session's composer directory are copied into the target's and belong to the new
message, so withdrawing it there deletes them; a path outside the composer directory, such as a file named by a path of
its own, is kept as it is and belongs to no message. The source's files are then removed as a withdrawal removes them,
so those of a message written already (one back as Not delivered) stay with the source session, whose agent may still
be reading them.

A refused transfer changes nothing and raises an error alert saying the message could not be transferred. A refusal
about the target — the target unknown or archived, its queue full, or its agent not taking the message — names the
target session; any other names the message's own session. The refusals are listed in "Requests and events" below.

## Lifetime of the queue

When the user archives a session, opens an unarchived session in its agent's app or deletes an unused session,
the confirmation shows **Queued messages** if any messages will be discarded unsent. It gives the total and
lists the session's queue first, then the queues of the sessions being archived with it, even with the composer
closed. The list and total follow changes to the queues and the group. When the last message leaves, the section
disappears and the action still needs confirmation.

Each bullet shows the same single-line preview as the queue popover (see "The queue line" below). For a message
with attachments, a paperclip and the combined count of images and files stay fixed beside the preview as it
scrolls (see "Names too long for their space" in `docs/product/labels-and-tooltips.md`).

- **The queue and the default send mode are stored with the session**: they survive a daemon restart and the session's
  interruption. A message being sent at a restart comes back waiting, and `when_idle` messages go again once the session
  is resumed and idle. At a planned stop, a queued message delivery has not written yet comes back to the queue rather
  than being carried to the next daemon as text. One delivery wrote and then queued again (see "Messages that come
  back" above) has left the queue as written, and is carried to the next daemon, or to the session taking over a
  handoff, as text, as any other message is.
- **Archiving the session drops its queue**, and hands each message's content back in a notice of its own
  (`queued_message_discarded`), shown as an error alert titled that a queued message was dropped, saying it was dropped
  because the session was archived, with the message's content under it to copy: its text in order, each mention as
  what it sends, and each image and file as its path where it stood, an image's set apart by a space from text it would
  touch. A message still being prepared when the session is archived or deleted cannot join the queue afterwards.
- **A queued message this build cannot read** — one a newer build stored with a kind of segment this build does not
  know — is left out of the queue the daemon loads, so no client sees it and nothing sends it, but it is kept in the
  database, after the session's other messages, whenever the daemon writes that queue, for the build that wrote it to
  read again. Archiving the session discards it with the rest of the queue, with no notice, as there is nothing of it
  to hand back.
- **Deleting the session** removes its queue and its composer directory.
- **A session's queue holds at most 100 messages**; one more is refused with `limit_exceeded` (`limit`
  `queued_messages`, `max` 100). A message coming back to its row is put back even past that bound.

## The queue line

The queue entry appears when the selected, unarchived session has queued messages. On iOS the count opens a
native sheet with the same actions (see "In the iOS app" in `docs/product/message-composer.md`). On desktop:

- With the composer open, a **Queued messages** button sits in the toolbar below the editor, before **When to send**,
  with the count as a badge on its corner. It opens the queue popover above the toolbar. Where the toolbar is too narrow
  for its buttons' texts (see "The editor" in `docs/product/message-composer.md`), it is a message icon with the same
  badge, and its tooltip says how many messages are queued.
- With the composer closed, a compact line at the top of the conversation view shows the count and a **View** button
  that opens the queue popover. The line follows the standing notices banner and the upload notice (see
  `docs/product/standing-session-notices.md` and "The upload notice" in `docs/product/dropping-files-onto-a-terminal.md`).

While any queued message is marked Not delivered or Refused (see "Messages that come back" above), the queue entry says
how many: the toolbar button ends with a warning badge, "N not delivered", counting the marked messages whatever their
mark, whether it shows its text or only its icon, and the top line takes the warning style, led by the warning mark,
with the same badge after its count. The button's tooltip as an icon says that count too.

The accessible names of the button and **View** say how many messages are queued and how many were not delivered. The
button's starts with "Queued messages" while that text shows, and as an icon is the same as its tooltip.

Screen readers hear the count once when the queue first receives messages while the session is open. They hear, once,
politely, when a queued message is first marked while none was, that a queued message was not delivered (with the
count where several were marked at once); a further mark while one stands is not announced, the badge and each row's
mark carrying it. A send now refused with its message marked on its row is announced once with the reason its row
gives, which stands in for the first-mark announcement it would otherwise bring. When a message starts to wait on the input
box, whoever sent it, they hear that once for that message, in place of the count it may add to. These announcements are made whether
the line or the composer's button shows the queue, and are held while the conversation view is out of reach.

The popover lists the messages in queue order under **Queued messages**, those waiting on the input box first (see
"Messages waiting on the input box" above). Each row shows the following.

- the start of the message on one line, its mentions, images and files as the chips the editor shows (see "Chips" in
  `docs/product/message-composer.md`), display only: a chip here opens nothing. A slash command is in a monospaced
  face. Where the line is clipped, its tooltip gives it as text, each session by its title and each path in full;
- its mode, **When idle** or **Manual**, with the same icon as in the composer;
- **Command** for a slash command, and how many images and files it carries, counted together as files;
- **Not delivered** or **Refused**, for a message that came back (see "Messages that come back" above), followed by a
  mark whose popover, **Why it was not sent**, gives the reason in the user's language and then the step for that row:
  to send the message again from the queue, to remove it (or what is left of it) from the input box first where it
  may still be there, or to check the conversation first where the session may have acted on it. It never shows the
  message's own text, which the row already shows, nor an alert's offer to copy it;
- an **Editing** badge while the message is being edited in this window's composer.

Each row ends with **Send now** (unavailable while the message is being edited), and a **Message actions**
menu holding **Edit**, only while the composer is on in the window and unavailable for a message holding content this
client cannot read (see "Editing a queued message" in
`docs/product/message-composer.md`), the two modes **When idle** and **Manual** with the current one marked, **Transfer
to** (see "Transferring a queued message to another session" above), **Move earlier**, **Move later** and **Withdraw**. With more than one message, a row can also be dragged by its handle, with a mouse or a
pen, to another place, the row being dragged drawn lifted above the others; the menu's moves are the way for every
input. While a message is being handed over, its row's Send now is busy, a wait indicator over its icon: pressing it
does nothing, and it keeps keyboard focus. Only **Withdraw** remains available in **Message actions**. Its handle is
dimmed and starts no drag, while the other rows can still be moved around it. Withdrawal is refused once the
daemon can no longer take the message back (see "Sending a queued message now" above). The order shown is the daemon's:
a drop shows the new order until the daemon's queue changes, and falls back where the move is refused. When a row leaves
with keyboard focus in it, focus goes to the Message actions button of the row now in its place, else of the row before it (never to
Send now, where a repeated Enter would send it). A failure raises an error alert saying the message could not be sent,
could not be withdrawn, or the queued message could not be changed.

With the composer open, `F6` lands in the editor and `Tab` reaches the queue button in the toolbar. While the top
line is visible, it is a stop of its own in the `F6` cycle just before the conversation view, and focus lands on
**View** (see "Moving focus between regions with F6" in `docs/product/moving-focus-between-regions.md`). When the
line goes while one of its controls holds keyboard focus, focus returns to the conversation view.

## Requests and events

A queued message as the daemon sends it:

```
QueuedMessage { id, segments: MessageSegment[], command,
                mode: "when_idle"|"manual",
                state: "waiting"|"sending",
                failure?: { kind: "not_delivered"|"refused", code, params, message },
                created_at, wait?: BoxWait }
MessageSegment { kind: "text", text }
             | { kind: "mention", mention: "file"|"directory"|"session", label, content }
             | { kind: "image", path }
             | { kind: "file", path }
```

`segments` are the message in the order the user wrote it, never empty, neighbouring texts joined and no text empty:

- `text`, written as it is;
- `mention`, a chip that shows `label` (a file's or directory's name, a session's title) and is written as `content`
  (the full path relative to the project's root, in single quotes where it holds whitespace; a session's id);
- `image`, an image by its path, any number in a message, each one saved for this session, given to the agent as an
  attached image in its place among the rest where the agent can take it there (see "Sending images with a message" in
  `docs/product/slash-commands-and-image-messages.md`);
- `file`, written as its path, bare or in single quotes as a POSIX shell quotes it, where it stands.

`command` marks the message as a slash command, sent as `send_command` sends one; a command holds one text, the
command, stored as it will be sent, with its control characters removed and its surrounding whitespace trimmed, by
`create_queued_message` and by an `update_queued_message` that gives `segments` or `command`. `failure` is the mark of a
message that came back, with the code and parameters of the notice or refusal. A message stored by a build that kept
a message's text, images and files apart is read with its images first, then its text, then its files on a line of
their own, set apart by spaces, as it was sent then. The window shows nothing of a segment of a kind it does not know.

| Request | Fields | What it does |
|---|---|---|
| `create_queued_message` | `session`, `segments`, `command?`, `mode?` | Puts a message at the end of the queue of a session that is not archived, running or not. `mode` is `now`, `when_idle` or `manual`, defaulting to the session's default; `now` sends it at once, as `send_queued_message` does. Its image segments are any number of paths `save_pasted_image` answered for this session. Answered with `queued_message_created` (`id`, `message`, the new message's id) |
| `update_queued_message` | `session`, `message`, `segments?`, `command?`, `base?` | Changes a waiting message: a field left out stays, `segments` given replace the message's whole. Answered with `queued_message_updated` (`id`, `content`) when given `base`, otherwise with `ack` |
| `set_queued_message_mode` | `session`, `message`, `mode`, `base?` | Sets the mode a message waits in, `when_idle` or `manual`. Answered with `ack` |
| `move_queued_message` | `session`, `message`, `position` | Moves a message to `position`, counted from 0 among the other messages; past the end puts it last. Answered with `ack` |
| `send_queued_message` | `session`, `message` | Sends a waiting message now (see "Sending a queued message now" above). Answered with `ack` once delivery has written or queued it, or the resume has started |
| `withdraw_queued_message` | `session`, `message` | Takes a message off the queue, deleting the files it owns (see "Files of queued messages" above). Answered with `ack` |
| `transfer_queued_message` | `session`, `message`, `to` | Moves a message to the end of the queue of the session `to` (see "Transferring a queued message to another session" above). Answered with `queued_message_created` (`id`, `message`, the new message's id); both queues are sent as `session_message_queue` |
| `set_session_send_mode` | `session`, `mode` | Sets the session's default send mode, `now`, `when_idle` or `manual`. Answered with `ack`; every client is sent the session again (`session_upserted`) |

Every change to a queue sends every client `session_message_queue` (`session`, `messages`), the session's whole queue
in order, empty once nothing is queued, the session archived or deleted included. `snapshot` carries `message_queues`,
the queue of every session that has queued messages. The session's default send mode is `Session.send_mode`.

`update_queued_message` and `set_queued_message_mode` can give `base`, the expected `{ segments, command }`.
The daemon checks both fields as it applies the change. A mismatch gives `write_conflict`, leaving the message,
its mode and its files unchanged. A mode change alone is no conflict.

An edit uses the content from when editing began. The reply's `content` gives the `{ segments, command }` that
this save stored, including final attachment paths and the normalised command, even if another edit has since
replaced it. A client restoring `when_idle` after saving can use that content as `base` so the restore cannot
send someone else's replacement.

Both ends must support the check. An older client omits `base`. An older daemon ignores it and answers a
successful save with `ack`. In either case a change the client has yet to see can be overwritten or sent.

Refusals:

- `create_queued_message` and `update_queued_message`: `unknown_session`; `session_archived`; `field_required` (`field`
  `segments`) for a message with no image and no file whose text is blank once its control and invisible characters
  are removed, or a command with images or files (for `update_queued_message`, judged on the message as the edit leaves
  it, fields left out included); `unreadable_request` (`field` `segments`) for an image that is not one of this
  session's, a path named more than once, an upload another request is taking, or a saved image or attachment whose
  path has gone away or changed during preparation, including a scratch path from a process that has ended, and
  (`field` `command`) for a command that is not one line
  beginning with `/` and its name; `provider_unsupported` for images to an agent that takes none, or a command to one
  that takes no slash commands; and, for `create_queued_message`, `limit_exceeded` past 100 messages. A refused request
  moves no file.
- `update_queued_message`, `set_queued_message_mode`, `send_queued_message` and `withdraw_queued_message`:
  `queued_message_not_found` for a message the queue no longer holds (sent, withdrawn or dropped since), and
  `queued_message_sending` for one being handed over (for `withdraw_queued_message`, one being handed over or written).
  `move_queued_message` is refused with `queued_message_not_found`, and a negative `position` with
  `unreadable_request`.
- `send_queued_message` answers a refusal of delivery with that refusal's error, and sets it as the message's mark;
  where the message is so marked back in the queue, the error carries `queue: "back"` among its params.
- `transfer_queued_message`, with nothing changed: `unknown_session` and `session_archived` for either session;
  `queued_message_not_found` for a message the queue no longer holds, or whose segments or command changed while it
  was being copied; `queued_message_sending` as for `withdraw_queued_message`; `unreadable_request` (`field` `to`) for
  `to` being the session itself, of the other level, or outside its project or console, and (`field` `segments`) for a
  file gone meanwhile; and, judged against the target's agent and queue as for
  `create_queued_message`, `field_required`, `provider_unsupported` and `limit_exceeded` (`limit` `queued_messages`,
  `max` 100).
- `set_session_send_mode`: `unknown_session`.
