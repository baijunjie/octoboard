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
messages are skipped and wait in place. A `when_idle` message never resumes a session: while the session has no
process it waits, and it goes once the session is resumed and idle. After any slash command from the queue is written
— sent now as well as sent by the daemon at an idle — which may start no turn (or one reported a moment late), the next
`when_idle` message waits until a turn has shown and the session is idle again, or until the session still reads idle
**5 seconds** after the command was written.

## Sending a queued message now

**Send now**, on a queued message or with the composer's Send now mode, hands the message to the session's message
delivery at once, whatever its mode and whatever the session's status, under delivery's own holds. A session with no
process is resumed (see `docs/product/archiving-and-resuming-sessions.md`), and the message is handed over once the
session can take one; a resumed session that ends again before it takes the message puts the message back, marked
**Refused** (the session is not running), with its mode kept. A send now refused at the hand-over — the session waits on
the user, say — leaves the message in its place, marked Refused with the reason and its mode kept, and raises an error
alert saying the message could not be sent.

While a message is being handed over it can no longer be edited or have its mode changed (see "The queue line" below for
how its row shows it), and it can be withdrawn only while it waits for the session it resumes, or while delivery holds
it queued and has not written it; not while it is being handed over or written. Once written it leaves the queue. A
message delivery held and then dropped unwritten — the session's process ended, or a relaunch or a handoff took
delivery's queue — comes back as it was, waiting, with no mark and its mode kept.

## Messages that come back

A message the queue handed over is never lost silently, and never sent twice by itself:

- **Not delivered.** Where delivery reports the message as not carried out — the notices `message_not_taken`,
  `message_not_sent`, `message_not_delivered`, `message_diverted_by_view`, `message_cleared_after_cancel`,
  `message_given_back_unsent`, `message_dropped_at_cancel` and `message_maybe_dropped_at_cancel` about it, or
  `queued_messages_dropped` for one written only in part — the message comes back to its place in the queue, switched
  to Manual and marked **Not delivered** with that notice's reason. It is never sent again by itself, since the agent
  may have taken it after all; where the notice is later withdrawn because the agent reported taking it, a message still
  as it came back leaves the queue again.
- **Refused by delivery.** A message delivery refuses once it holds it (`message_not_written`, `message_refused`,
  `command_not_recognised`, `command_not_found`), a send now included, comes back the same way, switched to Manual and
  marked **Refused**.
- **Refused at the daemon's own send.** A message the daemon was sending at an idle that is refused stays waiting in its
  mode where the refusal may pass — the session waits on the user, shows its folder-trust confirmation or has no
  process, or the daemon is stopping — and is otherwise switched to Manual and marked Refused.

Editing a message, changing its mode or sending it clears its mark.

## Files of queued messages

The images and files a message names that were saved for the session — pasted images and uploaded files (see
`docs/product/pasting-images.md` and `docs/product/attaching-files.md`) — are moved, when the message is queued, into
the session's composer directory, `~/.octoboard/composer/<session id>/` on the daemon's host, readable by its owner
alone, and the message carries their new paths; so they outlive the session's process, whose scratch directory goes
when it ends. The files are in place before the queue shows the message, and are moved back where they were when the
request is refused. A file another request has moved already, or a path named more than once among a request's
images and files, refuses the request (`unreadable_request`, `field` `segments`). A file named by a path of its own,
such as one dropped in the desktop application's main window, is not moved. For a session with no process, a pasted image or an uploaded file is saved straight into
the composer directory, so a message can be put together and queued for an interrupted session.

- **Withdrawing a message, or an edit that drops a file from it**, deletes only the files that message's own queueing
  or edit moved in, and none of a message that was written already (one back as Not delivered), whose files the agent
  may still be reading.
- **The files of a sent message stay**, since the agent reads a file named by path whenever it gets to it; the
  directory goes when the session is deleted (see `~/.octoboard/composer/<session id>/` in
  `docs/product/files-octoboard-owns.md`).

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

- **The queue and the default send mode are stored with the session**: they survive a daemon restart and the session's
  interruption. A message being sent at a restart comes back waiting, and `when_idle` messages go again once the session
  is resumed and idle. At a planned stop, a queued message delivery has not written yet comes back to the queue rather
  than being carried to the next daemon as text.
- **Archiving the session drops its queue**, and hands each message's content back in a notice of its own
  (`queued_message_discarded`), shown as an error alert titled that a queued message was dropped, saying it was dropped
  because the session was archived, with the message's content under it to copy: its text in order, each mention as
  what it sends, and each image and file as its path where it stood, an image's set apart by a space from text it would
  touch.
- **A queued message this build cannot read** — one a newer build stored with a kind of segment this build does not
  know — is left out of the queue the daemon loads, so no client sees it and nothing sends it, but it is kept in the
  database, after the session's other messages, whenever the daemon writes that queue, for the build that wrote it to
  read again. Archiving the session discards it with the rest of the queue, with no notice, as there is nothing of it
  to hand back.
- **Deleting the session** removes its queue and its composer directory.
- **A session's queue holds at most 100 messages**; one more is refused with `limit_exceeded` (`limit`
  `queued_messages`, `max` 100).

## The queue line

The queue entry appears when the selected, unarchived session has queued messages. The iOS app shows neither entry
below: its composer, shown for every such session, lists the messages and offers the popover's actions itself (see "In
the iOS app" in `docs/product/message-composer.md`).

- With the composer open, a button showing the queued message count sits in the toolbar below the editor, before
  **When to send**. It opens the queue popover above the toolbar.
- With the composer closed, a compact line at the top of the conversation view shows the count and a **View** button
  that opens the queue popover. The line follows the standing notices banner and the upload notice (see
  `docs/product/standing-session-notices.md` and "The upload notice" in `docs/product/dropping-files-onto-a-terminal.md`).

Screen readers hear the count once when the queue first receives messages while the session is open. The popover lists
the messages in queue order under **Queued messages**. Each row shows the following.

- the start of the message on one line, its mentions, images and files as the chips the editor shows (see "Chips" in
  `docs/product/message-composer.md`), display only: a chip here opens nothing. A slash command is in a monospaced
  face. Where the line is clipped, its tooltip gives it as text, each session by its title and each path in full;
- its mode, **When idle** or **Manual**;
- **Command** for a slash command, and how many images and files it carries, counted together as files;
- **Not delivered** or **Refused**, with the reason, for a message that came back (see "Messages that come back"
  above);
- an **Editing** badge while the message is being edited in this window's composer.

Each row ends with **Send now** (unavailable while the message is being edited), **Withdraw**, and a **Message actions**
menu holding **Edit**, only while the composer is on in the window and unavailable for a message holding content this
client cannot read (see "Editing a queued message" in
`docs/product/message-composer.md`), the two modes **When idle** and **Manual** with the current one marked, **Transfer
to** (see "Transferring a queued message to another session" above), and **Move earlier** and **Move later**. With more than one message, a row can also be dragged by its handle, with a mouse or a
pen, to another place, the row being dragged drawn lifted above the others; the menu's moves are the way for every
input, and the only one in the iOS app. While a message is being handed over, its row's Send now is busy, a wait
indicator over its icon: pressing it does nothing, and it keeps keyboard focus. Its Message actions menu is unavailable
and does not open, and its handle is dimmed and starts no drag, while the other rows can still be moved around it. Its
Withdraw stays, refused once the daemon can no longer take the message back (see "Sending a queued message now" above).
The order shown is the daemon's: a drop shows the new order until the daemon's queue changes, and falls back where the
move is refused. When a row leaves with keyboard focus in it, focus goes to the Withdraw of the row now in its place,
else of the row before it (never to Send now, where a repeated Enter would send it). A failure raises an error alert
saying the message could not be sent, could not be withdrawn, or the queued message could not be changed.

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
                created_at }
MessageSegment { kind: "text", text }
             | { kind: "mention", mention: "file"|"directory"|"session", label, content }
             | { kind: "image", path }
             | { kind: "file", path }
```

`segments` are the message in the order the user wrote it, never empty, neighbouring texts joined and no text empty:

- `text`, written as it is;
- `mention`, a chip that shows `label` (a file's or directory's name, a session's title) and is written as `content`
  (the full path relative to the project's root, in single quotes where it holds whitespace; a session's id);
- `image`, an image by its path, at most ten in a message, each one saved for this session, given to the agent as an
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
| `create_queued_message` | `session`, `segments`, `command?`, `mode?` | Puts a message at the end of the queue of a session that is not archived, running or not. `mode` is `now`, `when_idle` or `manual`, defaulting to the session's default; `now` sends it at once, as `send_queued_message` does. Its image segments are at most ten paths `save_pasted_image` answered for this session. Answered with `queued_message_created` (`id`, `message`, the new message's id) |
| `update_queued_message` | `session`, `message`, `segments?`, `command?` | Changes a waiting message: a field left out stays, `segments` given replace the message's whole. Answered with `ack` |
| `set_queued_message_mode` | `session`, `message`, `mode` | Sets the mode a message waits in, `when_idle` or `manual`. Answered with `ack` |
| `move_queued_message` | `session`, `message`, `position` | Moves a message to `position`, counted from 0 among the other messages; past the end puts it last. Answered with `ack` |
| `send_queued_message` | `session`, `message` | Sends a waiting message now (see "Sending a queued message now" above). Answered with `ack` once delivery has written or queued it, or the resume has started |
| `withdraw_queued_message` | `session`, `message` | Takes a message off the queue, deleting the files it owns (see "Files of queued messages" above). Answered with `ack` |
| `transfer_queued_message` | `session`, `message`, `to` | Moves a message to the end of the queue of the session `to` (see "Transferring a queued message to another session" above). Answered with `queued_message_created` (`id`, `message`, the new message's id); both queues are sent as `session_message_queue` |
| `set_session_send_mode` | `session`, `mode` | Sets the session's default send mode, `now`, `when_idle` or `manual`. Answered with `ack`; every client is sent the session again (`session_upserted`) |

Every change to a queue sends every client `session_message_queue` (`session`, `messages`), the session's whole queue
in order, empty once nothing is queued, the session archived or deleted included. `snapshot` carries `message_queues`,
the queue of every session that has queued messages. The session's default send mode is `Session.send_mode`.

Refusals:

- `create_queued_message` and `update_queued_message`: `unknown_session`; `session_archived`; `field_required` (`field`
  `segments`) for a message with no image and no file whose text is blank once its control and invisible characters
  are removed, or a command with images or files (for `update_queued_message`, judged on the message as the edit leaves
  it, fields left out included); `unreadable_request` (`field` `segments`) for an image that is not one of this
  session's, more than ten images, a path named more than once, or a file another request has moved already, and
  (`field` `command`) for a command that is not one line
  beginning with `/` and its name; `provider_unsupported` for images to an agent that takes none, or a command to one
  that takes no slash commands; and, for `create_queued_message`, `limit_exceeded` past 100 messages. A refused request
  moves no file.
- `update_queued_message`, `set_queued_message_mode`, `send_queued_message` and `withdraw_queued_message`:
  `queued_message_not_found` for a message the queue no longer holds (sent, withdrawn or dropped since), and
  `queued_message_sending` for one being handed over (for `withdraw_queued_message`, one being handed over or written).
  `move_queued_message` is refused with `queued_message_not_found`, and a negative `position` with
  `unreadable_request`.
- `send_queued_message` answers a refusal of delivery with that refusal's error, and sets it as the message's mark.
- `transfer_queued_message`, with nothing changed: `unknown_session` and `session_archived` for either session;
  `queued_message_not_found` for a message the queue no longer holds, or whose segments or command changed while it
  was being copied; `queued_message_sending` as for `withdraw_queued_message`; `unreadable_request` (`field` `to`) for
  `to` being the session itself, of the other level, or outside its project or console, and (`field` `segments`) for a
  file gone meanwhile; and, judged against the target's agent and queue as for
  `create_queued_message`, `field_required`, `provider_unsupported` and `limit_exceeded` (`limit` `queued_messages`,
  `max` 100).
- `set_session_send_mode`: `unknown_session`.
