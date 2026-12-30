# Slash commands and image messages

Besides a message of text, a client of the daemon can send a running session one of its agent's own slash commands to
run (`send_command`), and a message with images placed in its text (`send_message` with image segments). Both are the
user's own
writes, held to the rules of a client's `send_message` (see "Messages held until a session can take them" in
`docs/product/message-delivery.md`): refused while the session waits for the user (`session_waiting_for_user`) or while
its trust confirmation is, or may still be, up (`session_trust_pending`); written past a hold after a usage limit; and
otherwise queued behind what is queued for the session and written under the same holds and the same draft
preservation as any message (see `docs/product/draft-preservation.md`). Octoboard's own window sends neither request
itself: its message composer puts commands and messages with images on the session's composer queue, which hands them
to delivery as these requests do (see `docs/product/composer-queue.md`). It shows the failure notices below.

## Which agents take them

Each provider declares, in its descriptor's capabilities, whether it takes images attached to a message
(`message_images`) and whether it runs a slash command sent as one (`slash_commands`). All eight supported agents declare both, including OpenCode. A provider that does not is refused the request with `provider_unsupported` (operation
`message_images` or `slash_commands`), and nothing is written. So is a slash command with no arguments for a provider
whose input box Octoboard has no measured way to clear, since a wrong completion could not be taken back (see below):
Ctrl-U pressed a line at a time, or a key the provider declares that empties the whole box at once at its idle prompt
(GitHub Copilot CLI's Ctrl-C, whose Ctrl-U empties only one line of a draft). Such a key is pressed once, only while
the session reads at its idle prompt with text in the box, and never mid-turn, where it may interrupt the turn; a clear
needed mid-turn falls back to Ctrl-U where the provider has it, and otherwise leaves the box as it stands. Saving the image a message would name is refused the same way for a session of a
provider without `message_images` (see "The request" in `docs/product/pasting-images.md`), so such a session has no
image to send.

## Sending a slash command

`send_command` takes the session and `command`: one line beginning with `/` directly followed by the command's name,
with any arguments after it. Control characters and the characters Claude Code treats as invisible are removed and the
line is trimmed first; anything else is refused with `unreadable_request` (`field`: `command`). The request is answered
with `ack` once the command is written.

- **Written as a command.** It gets none of the reshaping that keeps a message's leading `/` from running as a command
  (see "Messages held until a session can take them" in `docs/product/message-delivery.md`), and it always goes into
  the agent's terminal, also on a Codex session whose messages go through its private app server, which would hand it
  to the model as text; there it takes the terminal's draft checks.
- **Never beside other text.** A command goes only into an input box found empty, or emptied by the draft preservation's
  stash or clearing. Where the box holds text that cannot be cleared, a message would go in with it once its 30-second
  wait is over (see "When the composer cannot be cleared" in `docs/product/draft-preservation.md`); a command is refused
  instead, as not written (below), since the text would turn it into another.
- **Checked against the agent's completion.** The command is pasted on its own and the screen looked at before its
  Enter: each agent's slash-command completion runs the command it highlights on an Enter, not what was written. Claude
  Code ran `/probecmd` for a pasted `/probe`, Codex runs `/status` for a typed `/sta`, and Grok Build only completed a
  pasted prefix and sent nothing. Where the completion offers another command than the one written, the command is
  cleared from the input box and not sent, and the request is refused with `command_not_recognised` (`agent`,
  `command`, `offered`: the command offered, with its slash and without arguments). Where the agent's list says no
  command matches what was written (OpenCode's `No matching items`), the command is cleared and refused with a code of
  its own, `command_not_found` (`agent`, `command`): an Enter would have sent it to the model as a prompt. Where the clearing keys were refused or did
  not show, the command may be left in the box. A completion shows only for a lone `/name`, so a command with
  arguments has nothing to be checked against.
- **A space after a lone command, where the agent needs one.** A provider whose first Enter on a lone `/name` takes its
  completion into the box rather than running it (OpenCode) has a space typed after the command, as a key of its own,
  once the completion has been looked at and only while the provider reads its list up; the Enter follows only once
  the provider reads that list closed, which shows the space landed. No list read up before the space leaves the
  command in the box unsent, with no space typed; a list still up after it, or one the provider cannot tell of, leaves
  the command and its space there; either is a command left in the box.
- **A space after a last argument the agent would complete.** A command for Codex whose last word begins with `$` or `@`
  (`/plan use $name`) is pasted with a space after it, as a message is (step 5 of "A message is not written verbatim" in
  `docs/product/message-delivery.md`).
- **Sent once the box empties.** An agent's own command reports no prompt, so its Enter is confirmed by the input box
  emptying, not by a hook. A command left in the box is a message left in the input box whole, with the
  `message_not_sent` notice and no hold on later messages (see "A message written but not sent" in
  `docs/product/message-delivery.md`); its Enter is not pressed again.

## Sending images with a message

`send_message`'s `segments` are the message in order (see "Requests and events" in `docs/product/composer-queue.md`
for the segments): its image segments are any number of images, each a path `save_pasted_image` answered for this
session: a file saved in the session's own pasted images directory that still exists (see "Where the image is kept"
in `docs/product/pasting-images.md`). Any other path is refused with `unreadable_request` (`field`: `segments`). With
images, the text may be empty; each text is reshaped as a message's is, and only the message's first text gets the guard
that keeps a leading `/` from running as a command. Delivery hands the texts and images in their order to the session's
provider, which decides how they reach its agent:

- **Through Codex's private app server.** Codex takes the text and local images in the order the user placed them,
  whether the message goes into its queue or into a running turn (see "Messages through Codex's private app server"
  in `docs/product/message-delivery.md`). When the message includes nonblank text, Codex shows a numbered reference
  such as `[Image #1]` at each image's position. A message of images alone carries no extra text.
- **Terminals with inline images.** Claude Code, GitHub Copilot CLI, Grok Build, OpenCode and Codex without its
  private app server receive the text and image paths in order. Each agent puts its own image placeholder
  in the text where the user placed the image.
- **Terminals with separate attachments.** Pi, Qwen Code and Antigravity CLI receive the image paths first, in order,
  then the text in one paste. If any image comes after nonblank text, Octoboard includes a reference to every image
  at its original position in the text. `[Image #1]` refers to the first attachment, `[Image #2]` to the second, and
  so on. If all images precede the text or the message contains only images, Octoboard adds no references.
- **Waiting for each image in the terminal.** Each path is pasted on its own. Octoboard waits for the input box to
  show that image before the next paste or Enter. By default the box must show one more image placeholder or
  attachment than it held before. Pi shows a pasted image as its path and scrolls to keep the cursor's row in
  sight. There, the path just pasted counts as shown even if earlier images have scrolled out of view. A copy of
  that path already in the box, from a draft or the same image twice in one message, also counts.

  An image that does not show within 15 seconds stops the message there: nothing more of it is pasted, and it is left
  in the input box unsent — only in part where a piece of it was still to come (`message_left_in_part`, below), and
  whole, as a command left in the box above is, where the image was its last piece.
- **A text an image follows**, pasted in place, is waited on before the next paste, until the input box shows it put in,
  at one place, into what the box held just before it — a draft beside the message, with the cursor inside it, can take
  it mid-box — and settled. A long text the agent folds into a placeholder of its own (Claude Code's `[Pasted text #n +m
  lines]`) counts as shown only where the box adds that placeholder alone, at one place. A text of whitespace alone shows
  nothing to look for and is given the box's settle window instead. A text not shown so within 15 seconds stops the
  message there, left in the input box only in part (`message_left_in_part`, below), and so does a box that scrolls its
  start out of view, or draws again what it held before the paste, while the message is written, since the text is then
  not seen put into what it held.
- **Final text after an inline image.** When text comes both before and after the last image, Octoboard waits
  for the final paste to appear before pressing Enter. If the final text repeats earlier text, the box must show
  the new occurrence. If the agent folds the paste, a newly added placeholder counts. Text or a placeholder
  already visible when the last image appeared cannot by itself confirm the final paste.
- **The input box recognised before the message.** Image placeholders are counted on from what the box held before the
  message's first paste, and a text an image follows is told apart from it, so a box not recognised says nothing to go
  by and is not taken for an empty one. A message with images is not written while no box is recognised,
  however the box would otherwise be handled (taken read empty, cleared, stashed or as it stands): it waits in
  delivery's queue and is tried again, for 30 seconds at most from its first attempt that found no box, with no notice,
  and is then written all the same. Before a later text an image follows, the daemon waits up to 15 seconds for a box
  to be recognised, and stops the message there, left in the input box only in part, where none is. Images, and the
  last text, are written without this check.
- **A message left in the input box only in part** — stopped before its last piece, as above — was not sent, and is
  never counted as sent by a prompt the agent reports after it, which sent only the part. Every client is sent the
  `message_left_in_part` notice about the session, naming its agent (`agent`), with `queue: "back"` where the whole
  message is back in its composer queue (see "Messages that come back" in `docs/product/composer-queue.md`). The window
  shows the notice as an error alert titled "Message not sent, only part went in", saying only part of the message
  went into the input box so it was not sent, and telling the user to send it again and remove any part of it still in
  the input box; a notice tagged `queue: "back"` raises no alert. Nothing holds later messages for it: what it left
  in the input box is taken as the user's draft, which the next message stashes around itself or clears first (see
  "Clearing a draft past the grace period" in `docs/product/draft-preservation.md`). Its sender, where it waits on the
  write, is answered as for a message left unsent.
- **Inside one draft-preservation step.** The first paste goes in through the same check of an empty input box, stash
  or clearing as any message, and the rest of the message within that same step, so a draft the agent stashed around
  the message comes back only after the Enter. Unlike a command, a message with images goes in beside text that could
  not be cleared once its wait is over, as any message does.
- Grok Build drops an image it finds too small when the message is sent, with a notice on its own screen; the size it
  draws the line at is not known.

A message's mentions and files are written as text where they stand (see "Requests and events" in
`docs/product/composer-queue.md`); only its images are pasted apart.

## Queued commands and image messages

Neither is ever carried as text, since a command written as text would reach the model and an image is a file that
goes away with the session's process:

- **Images gone.** Pasted images are removed when the session's process ends, so a message with images still queued
  then — carried into the process an account switch or a change of model relaunches, say — is refused when its turn
  comes, as not written. Later messages go on.
- **A planned stop.** A command or a message with images still queued when the terminals are handed over is not saved
  for the next daemon: it is dropped, and only the daemon's log records it (see "What is queued crosses a planned
  restart" in `docs/product/message-delivery.md`).
- **A handoff.** One queued for a session being handed off is not forwarded to the receiving session: it is dropped,
  and counted in the `handoff_messages_dropped` notice about the receiving session (see "Messages for the original
  during a handoff" in `docs/product/handing-off-sessions.md`).

## The failure notices

A command or a message with images that fails this way fails alone: it is not sent by any route or written again, and
the messages queued behind it go on. Its sender, where it waits for the answer, is refused with the error of the same
code; every client is sent the notice about the session in any case.

- **`message_not_written`** (`agent`, `detail`): the message could not be written as it was sent, through no fault of
  the agent's — its images are gone, or a command could only have gone beside text the input box holds and that could
  not be cleared. The window shows it as an error alert titled "Message not sent", saying a message queued for the
  session could not be written, so it was not sent, and that later messages are still sent, with the reason
  (`detail`, English) under its details.
- **`command_not_recognised`** (`agent`, `command`, `offered`): the agent would have run `offered` instead of the
  command written. The window shows it as an error alert titled "Command not sent", saying which command would have
  run, and to clear the command from the input box if it is still there.
- **`command_not_found`** (`agent`, `command`): the agent has no such command. The window shows it as an error alert
  titled "Command not sent", saying the agent has no command of that name, and to clear the command from the input
  box if it is still there. A window older than this code shows the daemon's English message.
