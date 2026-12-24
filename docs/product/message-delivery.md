# Message delivery

How Octoboard writes into a running session everything it has to put there — an instruction from an owner, a report,
information shared by another session, the answers to a question set, a client's own
message — and when it holds one back. A slash command or a message with images a client sends goes through the same queue and holds; what is particular
to them is in `docs/product/slash-commands-and-image-messages.md`. A message from a session's composer queue is handed
to this delivery in the same way; the queue in front of it, and what becomes of a message delivery reports back, are in
`docs/product/composer-queue.md`. A notice below about a message that comes back to its composer queue's row raises no
error alert, the row showing it instead (see "Messages that come back" there).

## Messages held until a session can take them

A session that is working or at its prompt (paused, done, awaiting instructions, with child sessions working, or working
in background) takes a message straight away, unless one of the holds below applies to it, or it is held behind a
message its agent did not send (see "A message written but not sent" below). A message written mid-turn is taken by the
agent: Claude Code and Grok Build queue it and run it once the turn ends, though Claude Code can also take it into the
turn still running, and Codex steers one written into its terminal into the running turn. Codex's private app server
(see "Messages through Codex's private app server" below) steers it into the running turn too where it can, and
otherwise puts it into Codex's own queue, which runs it as a turn of its own after the running one. What becomes of such
messages when an owner interrupts the turn is in "Messages during an interrupt" in `docs/product/interrupting-turns.md`.

**A mid-turn text write to Claude Code can briefly hold later messages.** With hooks active, Claude Code reports a
message as it queues it. After writing a text-only message into the terminal mid-turn, Octoboard waits up to one
second for a report matching that write. Once the report arrives or the wait expires, later writes can proceed under
the other holds below. Any notice about an unconfirmed message follows the rules below. Slash commands and messages
with images bypass this wait.

**Text in the session's input box holds a message too.** Octoboard does not write a message into a terminal together
with a draft the session's input box shows: it sets the draft aside with the agent's native stash where it can, and
otherwise waits a grace period of three seconds for the user; past it, the input box is cleared first and the user is
told what it held. Where it cannot be cleared, the message waits 30 seconds more and then goes in with the text, and the
user is told so and handed that text back. A message that goes through Codex's private app server (see "Messages through
Codex's private app server" below) leaves the input box alone. The rules, the cases where text the screen does not show
can still go in with a message, and the notices are in `docs/product/draft-preservation.md`.

**A message given back at a cancel and cleared is written again.** On an agent that holds a message written while a
turn runs for the end of the turn and, when the turn is cancelled, puts it back in its input box unsent, the message is
cleared from the box before the next message goes in (see "Clearing a draft past the grace period" in
`docs/product/draft-preservation.md`). Its sender was answered that it was delivered when it went in, so the message has
to arrive: it is put back at the front of the session's queue, as it was written (its header with it), and written
again right after the message it was cleared for, still behind that message if that one has to wait. This holds
whoever sent it and whatever has become of the sender since: an instruction from an owner, shared information, a report
to an owner (also from a reporter archived since), a notice of Octoboard's own. Nobody is told: the user gets no alert,
and the sender no message. A message is written again **twice** at most, so written three times in all; each time takes
a turn cancelled while the agent held it.

The message is dropped instead, and the user is sent `message_cleared_after_cancel` with its text, to copy and send
again, only where it cannot be written again:

- it has been written again twice already;
- it was more than text — a message with images, a slash command — whose text alone is not the message;
- it was not written by the session's queue, or the queue has written sixteen later messages into the session since;
- the daemon is stopping and has saved its queues;
- an owner's interrupt cleared it while the box showed only the agent's placeholder for a long paste (see the next
  paragraph).

**A message given back at an owner's interrupt is held until the next message.** An interrupt made with
`interrupt_session` clears what the agent puts back in its input box right after its key (see "The input box
afterwards" in `docs/product/interrupting-turns.md`). Where what it cleared is the message given back, recognized as
above (the agent's provider declares that a cancel gives held messages back, and the box began with that message's
own text, or with several messages written during the turn in the order written), the message is written again too,
but held: no message is being written that it could follow, and writing it at
once would start a new turn, while the interrupt is meant to leave the agent stopped. It is put back on the session's
queue, and nothing writes it until another message is taken from that queue and written into the session; it is then
written right after that message, ahead of any queued behind it. It counts against the same bound, and where it cannot
be written again, in the cases listed above, the user is sent `message_cleared_after_cancel` with its text, here too.
Where the box showed, in place of text, only the placeholder the agent shows for a long paste (Claude Code's
`[Pasted text #1 +24 lines]`, for instance), nothing tells whether it stood for that message or for the interrupted
prompt: written again, the message could be delivered twice, and dropped unseen, it could be lost. So it is not written
again, and the user is sent `message_cleared_after_cancel` with the message's own text, as Octoboard wrote it, rather
than the placeholder the box showed. Anything else the interrupt clears, such as the interrupted prompt the agent put back, is not written again. A held
message counts as queued (`queued_messages` includes it) and goes where the session's queue goes: a planned stop saves
it for the next daemon, and a handoff or a restart of the session's process carries it over, in each case as an ordinary
queued message from then on, no longer held, so written as soon as the queue is next written; it is dropped with the
queue when the session's process ends (an exit, an archive), and lost with the rest of the queue if the daemon stops
without a planned stop.

**A message that went through a channel of the agent's own is written again only when that channel says the agent
gave it back.** Such a message (one the session's own server took, see "Messages through Codex's private app server"
below, or its extension's channel, see "Messages through an extension's channel") was never
written into the terminal, so nothing of it is looked for in the input box, nothing is cleared for it, and it is never
written again because of what the box shows. An agent that drops a message it took through its channel when the turn
is cancelled has its channel say so, once nothing of the message is left where the agent would send it by itself: the
message is then put back on the session's queue held, exactly as one an interrupt cleared is (written right after the
next message taken for the session, against the same bound of twice), and where it cannot be written again the user is
sent `message_given_back_unsent` with its text, to copy and send again: a notice of its own, since nothing was put back
in an input box and nothing was cleared from one. A message is written again whenever the channel says so, however
soon after it took the message, even before Octoboard has finished handing it over. A channel that does not say so has
delivered the message: none of the released agents gives back what its channel took.

**Several messages given back at one cancel are each written again, in the order they were written in.** Octoboard
keeps the text of every message it wrote into a session's conversation view while the turn ran (the latest sixteen), until the
next turn begins, the agent reports sending one, or a message is written at the prompt. An input box that begins with
the latest of them, one after another in their order, whatever the agent puts between two (an empty row, a row break),
holds those messages given back; what follows them, set off by whitespace, is the user's own text. The box is cleared
as for one message; each message is put back at the front of the queue and written again after the message it was
cleared for, each against its own bound of twice, and one that cannot be written again is told by its own
`message_cleared_after_cancel`. The user's text is handed back by `draft_discarded` alone, without the messages. See
"A message given back at a cancel" in `docs/product/draft-preservation.md`.

**A message an agent drops at a cancel is written again too, where the agent's provider says its cancel drops them.**
Some agents hold a message written while a turn runs and, cancelled before they have sent it, drop it with nothing put
back in the input box (Qwen Code's Ctrl-C). For a provider that declares so, a cancel the agent reports (by a hook, by
its status reports, or by the reported cancel its provider declares its status reports carry beside its hooks) for an
open turn puts every message Octoboard wrote into that turn's terminal, and that the
agent has not reported sending, back on the session's queue held: written after the next message taken for the
session, in the order they were written in, against the same bound of twice, with nobody told. One that cannot be
written again (it was more than text, the bound is used up, the queue did not write it) is told to the user by
`message_dropped_at_cancel`, with its text: a notice of its own, since the agent gave nothing back and nothing was
cleared from an input box. A message is never written into an agent that took it: only a provider
whose agent reports a held message it takes, as a prompt sent with its text, declares such a cancel, and a launch
without those reports (one whose hooks the user switched off in their own settings, one started without Octoboard's
additions, or one whose hooks never arrived; see `docs/product/launching-without-octoboards-additions.md`) has nothing written again at its
cancel, as its provider answers for that launch: a message the turn took could not be told from one the cancel dropped,
and would run twice. Instead every client is sent, for each message Octoboard wrote into that turn's terminal, a
`message_maybe_dropped_at_cancel` notice with its text, shown as a warning in the error alert, titled "Message may not have been
carried out", for the user to check against the conversation and send again if the session did not act on it; a later
cancel of the same turn names none of them again. The session that sent it, where a session did (an instruction, a
report, shared information), is told the same with its text, in a notice of Octoboard's own ("Message from
Octoboard: …", each message's text quoted), one note for all of its messages, through the channel a sender is told
what became of what it sent: queued while it cannot take a message, kept for it while it is interrupted, refused once
it is archived. Every path that tells the user a message a session sent was not carried out tells its sender the same
way: a message no turn took, one a cancel may have dropped or dropped for good, one given back unsent, one gone
elsewhere. The queue keeps who sent each message for as long as a cancel or a turn's end can still show it was not
carried out; the user's own messages and Octoboard's have no sender to tell. That record does not cross a daemon
restart, nor a message kept in the store for an interrupted session, nor one forwarded to the session that takes over
a handoff: such a message has no sender Octoboard knows of, so only the user is told if it turns out not to have been
carried out. A message the cancel told as possibly not carried out that the box then shows given back is cleared out of
the way of the next message with nobody told again: its notice already carries its text, so it is never written again
nor told as a draft. A message so reported is no longer among the ones put back, and one put back that the agent reports sending while it is still held
leaves the queue again. Where the same agent's other cancel key gave the messages back instead, what the input box
then shows of them is what is left of messages already put back: it is cleared out of the way of the next message,
nothing is written twice, and only text the user typed after them is handed back, by `draft_discarded`; the user may
then have been told by `message_dropped_at_cancel` of a message that could not be written again, though the key that
cancelled put it back in the box, since nothing tells the two keys apart when the cancel is reported. A message already
told by `message_cleared_after_cancel` is not told a second time. None of the released agents declares such a cancel.

**A message no turn took is told as not sent, where the agent confirms writes by reported prompt.** For an agent whose
writes are confirmed only by its report of each prompt it sends (Claude Code and OpenCode), a message Octoboard wrote
into a turn's terminal is taken once the agent reports it: Claude Code reports a message it queues mid-turn as it
queues it, OpenCode when a turn takes it, which can be a turn of its own that starts just after the idle. So a message
written while a turn ran that the agent has not reported taking when the turn ends (by its end, not a cancel), nor
within 10 seconds after, was not sent: every client is sent a `message_not_taken` notice with its text, shown as an
error alert titled "Message not taken", and the session that sent it, where a session did, is told the same as above.
It is not written again: it may still be in the input box. A message the agent reported taking, at any time before
that, is never told so, nor is a slash command or a message of images alone, for which the agent reports no prompt,
nor a message whose images are pasted among its text rather than all before it (see "Sending images with a message" in
`docs/product/slash-commands-and-image-messages.md`), for which Octoboard has no prompt to match what the agent reports.
A prompt that looks like one the agent sends itself (a task notification it quotes, say) counts if it matches a message
Octoboard wrote. For Claude Code, a report matching a single message takes priority. A report matching several
complete consecutive messages joined in the order they were written counts each as taken. If the report arrives
within 10 minutes of a notice, Octoboard withdraws the notice for each matched message
(`session_notice_withdrawn` naming its text) and tells its sender that it ran, so neither the user nor the sender sends
it again. What is still untaken when the session's process ends, or when its terminal is handed to the next daemon,
is told at once, as nothing would tell it after.

**A launch may hold its first message until the agent can offer Octoboard's tools.** Some agents offer the tools of
Octoboard's MCP server to their model only once that server has answered a listing of its tools, which can be later
than the input box (Antigravity CLI). For a provider that declares a wait, nothing is written into a launch (its first
task and every other message alike) until the session's MCP server has answered its first listing, or the time the
provider states has passed since the launch, whichever comes first; the session's writes read as held for `starting`
meanwhile. The listing counts whenever it is answered, before the launch is registered included, and a session whose
process a restarted daemon took over does not wait. None of the released agents declares a wait.

Octoboard retries queued messages automatically when the session can take them, including after its input box is
redrawn. A sender told its message was queued must not send it again. The ordinary queue lifetime below still applies:
relaunching a session does not preserve messages held only in its running process's queue.

**A message is not written verbatim.** Its text is reshaped in the steps below, in this order:

1. Every control character except newline and tab is removed.
2. Every character Claude Code treats as invisible is removed. Claude Code does not send a prompt that holds one: it
   removes them, leaves the cleaned text in its input box for the user to review and send, and starts no turn, so the
   Enter Octoboard writes after the message would be spent on that hold and the message would sit unsent, one written
   mid-turn included (see "A message written but not sent" below). The usual carriers are the bidirectional
   isolates (U+2068, U+2069) the UI wraps values in, which agents copy from what the UI shows. The set follows Claude
   Code 2.1.304: U+00AD, U+034F, U+061C, U+115F, U+1160, U+17B4, U+17B5, U+180B–U+180F, U+200B–U+200F, U+2028–U+202E,
   U+2060–U+206F, U+3164, U+FE00–U+FE0F, U+FEFF, U+FFA0, U+FFF0–U+FFFB, U+1107F, U+13430–U+1343F, U+16FE4,
   U+1BCA0–U+1BCA3, U+1D173–U+1D17A and U+E0000–U+E0FFF. The line and paragraph separators (U+2028, U+2029) become
   newlines instead. Inside emoji the characters Claude Code keeps are kept: a zero-width joiner between two
   pictographs, a text or emoji presentation selector (U+FE0E, U+FE0F) right after an emoji, and one between a digit,
   `#` or `*` and the keycap mark U+20E3. Claude Code's exceptions that depend on the surrounding script — a joiner
   among Arabic or Indic letters, a zero-width space in Thai and similar scripts, a direction mark in a right-to-left
   line — are not kept: those characters are removed. Nor is its exception for the England, Scotland and Wales tag
   flags: their tag characters are removed, so each arrives as a plain black flag. Private-use and unassigned
   characters, and format characters outside the set, pass through. The removal applies whatever the session's agent;
   Codex and Grok Build have not been measured for such a hold.
3. A message that would otherwise begin with `/` is written with a guard in front, so it reaches the model as text
   instead of being run as one of the agent's own slash commands: a single leading space for Claude Code and Codex, and
   a zero-width space (U+200B) for Grok Build, which runs a command pasted after a space, a line break or a no-break
   space all the same (measured on 1.0.89); the agent reports the guard as part of the prompt. The check is made on the
   text left after the removals, so a removed character in front of a slash command does not keep it from being
   guarded.
4. For a Claude Code session only: a line, or a part of one starting at a space right before `/` or a Windows drive path
   (`X:\`), that ends in an image extension (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`) has its last word wrapped in
   backticks, so ``- /a/b.png`` arrives as ``- `/a/b.png` ``. Claude Code reads such a piece as an image to attach and,
   in doing so, loses the Enter written after the message, which would then sit unsent in its input box, one written
   mid-turn included (see "A message written but not sent" below). The path stays readable text, unless it contains a
   space, which the backticks then split; a path line inside a fenced code block is wrapped as well. A path followed by
   punctuation or already in backticks is not touched. Codex and Grok Build have not been measured for this.
5. For a Codex session only, and only where the message goes in through the terminal: a message whose last word begins
   with `$` or `@` (`$name`, `see @notes.txt`) is written with a space after it. Codex opens its list of skills or files
   for such a word, and the Enter written after the message would pick an entry of that list and leave the message
   unsent. Codex removes the space as it sends the message, so the model and the conversation have the text as written.
   A slash command sent as a command (`/plan use $name`) gets the space for the same reason, though not the guard of
   step 3.

This holds for everything Octoboard writes into a running session — an instruction, a report, information shared by
another session, the answers to a question set, the instruction `resume_session` hands over, the prompt to continue
after an account switch — because all of them can carry model-authored text and none is reviewed first.

**An instruction `resume_session` hands a Claude Code session that resumes a conversation is not written at all**, nor
is the prompt to continue that an account switch sends one (see "Continuing after a switch" in
`docs/product/switching-session-accounts.md`), nor the task a client's `open_session` request gives together with a
conversation to resume (`resume_agent_session_id`; see "Opening a new session on a found conversation" in
`docs/product/resuming-a-conversation-by-its-session-id.md`), which is that resume's instruction: it is given to the
launched agent as the prompt its launch starts with, and a session opened that way comes up working on it, since Claude
Code can ask "Resume this conversation?" at a resume launched without one, and a message written into that dialog would
be thrown away (see the screens that hold messages, below). The prompt is reshaped by the first three steps (with a
single leading space as the guard, whatever the agent) and then passed after a bare `--` (see "How each agent is given
the injection" in `docs/product/per-agent-launch-specifics.md`), so one that begins with `-` is passed as it stands;
one that is nothing but whitespace once reshaped is dropped, and the session resumes with no prompt. Such a prompt is
neither queued nor checked as below. For any other session, Claude Code's included when it has no conversation to
resume, the instruction or prompt is queued and written like any other message, and so is a task given with a
conversation to resume to Codex or Grok Build, the session it opens coming up at its prompt until that message is
written.

**A blank message is refused.** A message passed to a client's `send_message` request or to an owner's
`instruct_session` tool that is nothing but whitespace once its control characters and invisible characters are
removed is not written: a client is refused with `field_required` (field `text`), an owner's tool with that reason in
prose.

An instruction, a report or information shared by another session, for a session that **cannot** take one right now — it
is waiting for the user at a permission prompt or a question — is queued rather than dropped, and delivered as soon as
the session can take one, oldest first. A session that sent an instruction or shared information is told it was queued
and that it must not send it again. The wait can outlast the user's answer: a prompt the session's hand was raised for
keeps it up until the agent's next event, which for a granted permission prompt is the end of the call it let through,
unless Octoboard published that prompt and sees it leave the screen (see "When the prompt leaves the screen" in
`docs/product/pending-interactions.md`). While a client's answer to a published prompt is being pressed, nothing queued
for the session is written into it. A Codex action title also holds messages; when it clears, delivery resumes if the
last hook-reported status permits it (see "The raised hand" in `docs/product/session-statuses.md`). A session shown
waiting for the user only because the user has not answered its questions is not waiting in this sense: what is
written to it goes in as to any session in its agent's own status (see "The session waits for the user" in
`docs/product/questions-card.md`).

A message for a session with no process running is refused outright: a resume starts the agent at
its prompt and replays nothing. The exceptions are information shared with an interrupted session, and the reports and
notices for an interrupted owner, which are kept until the session is resumed (see "Information for an interrupted
session" in `docs/product/information-between-sessions.md` and "Reports and notices for an interrupted owner" in
`docs/product/reporting-to-owners.md`). Anything still queued when a session's process ends goes with it, unless the
session is being handed off to another agent, whose queue is kept for the session that takes its place (see "Messages
for the original during a handoff" in `docs/product/handing-off-sessions.md`), its process is being restarted for a
change of its account's sharing, or by an account switch or a change of its model or effort (see "What is queued
crosses an account switch or a model change" below), whose relaunched process takes it, or it is kept for an
interrupted session, which stays kept for the next resume.

**What is queued crosses a planned restart.** A planned stop (see "Planned restart and planned stop" in
`docs/product/planned-restart-and-planned-stop.md`) leaves every session running, and with it what is queued for it.
From the moment the stop begins nothing more is written into any session; a message sent meanwhile is queued, as for a
session that cannot take one. Once the terminals are handed over, what is still queued for a running session — each
message whole, in its order, with the session that sent it — is saved for the next daemon (`~/.octoboard/restart-outbox.json`, see
`docs/product/files-octoboard-owns.md`), and from then on a message is refused with `daemon_shutting_down`, to be sent
again once the daemon is back. The next daemon, once it has taken the sessions over, writes the saved messages into
each session it took over still running the same process they were queued for, in order, each once (for the case
where a Codex session can run such a message twice, see "Messages through Codex's private app server" below). A session not
running that process any more gets none of them, as a session whose process ended with messages queued gets none,
apart from those kept for an interrupted session, which stay kept for its next resume; nor does a session whose
process is taken over only later, once its holder can be connected to. A message written only in part when the stop
began is not saved: it is reported lost, as a message cut short always is, and never written again whole. Nor is a slash
command or a message with images a client queued, which is dropped instead (see "Queued commands and image messages" in
`docs/product/slash-commands-and-image-messages.md`).

**What is queued crosses an account switch or a model change.** An account switch — the user's, an owner's or
Octoboard's automatic one, its restart on the session's own account once that account's quota has recovered included —
and a change of the session's model, reasoning effort or compatibility switches keep what is queued for the session
from before they end its process, and what is sent meanwhile, and write it into the process their relaunch starts,
oldest first, behind the relaunch's own instruction when it has one: the prompt to continue the session's task, with
any notice it begins with (see "Continuing after a switch" in `docs/product/switching-session-accounts.md`). A Claude
Code session that resumes a conversation is given that instruction as its launch prompt (see below), so what was
carried is written after it. While the restart runs, what it keeps is written nowhere and is not reported in
`writes_held`, the session showing as switching its account or as starting meanwhile; it holds nothing typed into the
session's conversation view. Once the relaunched process has started, what was carried is written as into any session, under
the holds of this section; the old process's hold after a usage limit (see below) does not come along. A message with
images among it is refused there, its images having gone with the old process (see "Queued commands and image
messages" in `docs/product/slash-commands-and-image-messages.md`).

- **A relaunched process that ends within the few seconds it is watched** has its instruction taken back. Where
  Octoboard then brings the session back up on the account it had, after its own switch failed (see "When the switch
  fails" in `docs/product/automatic-account-switch.md`), what was carried is written into that process, with no
  instruction.
- **Where nothing is brought back up** — a failed switch the user or an owner asked for, a failed change of model or
  effort, or a restore that fails too — what was carried is dropped, with no notice: only the daemon's log records it.
- **A switch or change refused before the process is ended** leaves the queue with the process still running.

**Messages are also held while a session's trust confirmation may be up.** A message's trailing Enter would answer
the agent's own folder-trust confirmation (see `docs/product/folder-trust.md`) — accepting it, and so trusting the
folder, at Codex's and Grok Build's, and declining it, which exits the agent, at Claude Code's. So from every launch of
a session, a resume included, everything Octoboard writes into it — an instruction, a report, information shared by
another session, the answers to a question set, the instruction `resume_session` hands over or the prompt to continue
after an account switch when it is not the launch prompt — is queued as above until the confirmation can no longer be
on screen and, for Claude Code, until the agent is reading its input:

- for Claude Code, until both of two things have happened, whichever comes last releasing the queue: the session's
  first hook report has arrived, which Claude Code sends only once it is past the confirmation — with none to answer,
  within a couple of seconds of starting, a launch or a resume with no prompt included — and the session's conversation view
  has bracketed paste on, which Claude Code turns on, and keeps on, once it starts reading its input. Bracketed paste
  has to be on when the first hook report arrives, or come on after it: bracketed paste turned on and off again
  before the report does not count. That covers Claude Code's probe of the terminal as it starts, which turns
  bracketed paste on and straight off again long before it reads its input, and the paste mode of its trust
  confirmation. From the first hook report on, whether Claude Code turns bracketed paste off again does not matter.
  With Claude Code's default renderer bracketed paste comes on before the first hook report, so the report releases
  the queue; with its fullscreen renderer (`"tui": "fullscreen"`) the report comes first. A message written before
  Claude Code reads its input would be left unsent in its input box, or wiped when a launch prompt is submitted. A
  Claude Code session whose hook reports never arrive is read as one without hooks 30 seconds after it starts, those
  seconds not running while its trust confirmation is up, and is then released as below. One whose first hook report
  has arrived but whose terminal never has bracketed paste on at or after it holds its messages for as long as it
  runs: they are never let through on time alone;
- for Grok Build, until its first hook report, which it too sends only once it is past the confirmation. The one
  exception: a Grok Build session that has sent none 30 seconds after its launch — a managed policy that allows only
  managed hooks keeps every hook of Octoboard's from running — has its messages let through anyway, provided its
  confirmation has not been recognised. A confirmation that has been, before those 30 seconds or after them, holds
  its messages until Grok's screen no longer shows it, or until a hook report arrives;
- for Codex, which reports nothing until its first prompt, until Octoboard's watch for the confirmation ends with none
  shown — at the first terminal title Codex sets, once its session has started; when that watch ends is in "How a
  confirmation is pressed" in `docs/product/folder-trust.md`. Once a confirmation is shown, they are held until
  Octoboard's press of it succeeds, a hook report arrives, or the person's own answer in the conversation view is seen to
  replace it on screen. A Codex session launched with Octoboard's hooks that neither sets a terminal title nor sends a
  hook report holds its messages for as long as it runs: they are never let through on time alone.

A session that runs without its hooks — one started without Octoboard's additions, or launched with less on a plan that
left the agent's hooks out, from its start, and one whose hooks were due and did not arrive within 30 seconds, from
then on (see `docs/product/launching-without-octoboards-additions.md`) — is released as a session the daemon took over
after a restart is: once its rendered screen shows its input box with no trust confirmation up, whether or not a
confirmation was seen and answered on the way, and whether or not the agent has set a terminal title. A confirmation
still up keeps the hold until it is answered.

These startup and trust holds do not prevent the user from answering in the conversation view. The temporary retention of
typing during native draft preservation is described in "Draft preservation has a bounded wait" in
`docs/product/draft-preservation.md`. A client's direct request to write into a session
(`send_message` in the daemon's client protocol) is refused instead of queued while the trust hold lasts, with the
error code `session_trust_pending`, saying to send it once the confirmation has been answered, or once the session
has finished starting if none appears.

**Messages are also held while the agent shows a screen only the user can answer.** Some of the agents' own screens
run no hook and set no terminal title that says the user is wanted (one raised mid-turn leaves Claude Code's title back
at its prompt, as a cancel would), and a message's paste and Enter would answer them: the message is thrown away
and the Enter picks whatever option is highlighted, or the text is sent somewhere other than the conversation.
Octoboard recognises these screens on the session's rendered screen, and while one is up everything it writes into
the session is queued as above. Each has a code, which the owners' tools report (see the end of this section):

| Agent | Screen | Code |
|---|---|---|
| Claude Code | "Resume this conversation?" at a launch that resumes a conversation with no prompt | `claude_resume_at_launch` |
| Claude Code | "Resume this conversation?" coming up by itself in an idle session | `claude_resume_idle` |
| Claude Code | "Resume from summary", offered at a resume | `claude_resume_from_summary` |
| Claude Code | "This session belongs to another account", raised at a resume under another login than the one that started the conversation (Octoboard turns it off with `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`, set on every Claude launch, the bare one included, since an account switch's relaunch falls to the bare one after an early exit); a message's Enter would pick the focused Exit and end the session | `claude_account_owner` |
| Claude Code | "Copy this session to …?", its confirmation after "Copy … and continue"; a message's Enter would pick the focused Go Back | `claude_account_copy_confirm` |
| Claude Code | A notice that waits for Enter, ending "Enter to continue · Esc to cancel" | `claude_notice` |
| Claude Code | "Make auto mode your default permission mode?", offered once when the account's settings name a default permission mode other than auto, after the prompt box at a launch or once a turn ends; its focused answer, picked by a message's Enter, would make auto the account's default | `claude_auto_mode_default` |
| Claude Code | The access request of its computer-use MCP server — titled "Claude wants to use" followed by the one app's name or by "these apps", or "Claude wants these permissions" when it asks for no app (from Claude Code 2.1.328), and "Computer Use wants to control these apps" before that — with "Enter to confirm · Esc to cancel" as a row of its own under it; raised mid-turn from inside the tool call with no permission hook; a message's paste is dropped and its Enter picks the focused answer: by default it refuses the access, or grants it if the focus was moved to Allow | `claude_computer_use_access` |
| Claude Code | "Computer Use needs macOS permissions" ("Computer use needs macOS permissions" on Claude Code 2.1.329), with the same footer row, shown by the same request in its place while Accessibility or Screen Recording is not granted; a message's Enter would open System Settings or try again | `claude_computer_use_permissions` |
| Claude Code | A permission prompt one of its subagents raised ("Bash command · from the test-writer agent"), which Claude Code reports as the subagent's and not the session's, so the session may be at its prompt or mid-turn beneath it; also any permission prompt whose title a short terminal leaves out, since it may be a subagent's; a message's Enter would approve the call | `claude_subagent_permission` |
| Claude Code | Its list of background agents under the prompt box, with the focus moved onto it | `claude_agent_list_focus` |
| Claude Code | A background subagent's view, showing that subagent's transcript in place of the conversation | `claude_subagent_view` |
| Claude Code | Its agents view, where what is typed starts another background session | `claude_agents_view` |
| Codex | Its sign-in screen | `codex_sign_in` |
| Codex | The choice between the session's and the current working directory, at a resume | `codex_resume_cwd` |
| Codex | The prompt to try a newer model | `codex_model_migration` |
| Codex | The nudge to switch to another model as a rate limit nears | `codex_rate_limit_nudge` |
| Codex | Its usage-limit prompt: the workspace credit-limit screen ("You've reached your workspace credit limit", asking the workspace owner to add more), with or without its "Notify owner?" question, and the "Usage limit reached" form asking whether to request a limit increase from the owner. The error lines a failed turn prints in the conversation are not this screen | `codex_usage_limit` |
| Grok Build | Its usage-limit screen, offering to upgrade, buy credits or try again | `grok_usage_limit` |

Every Codex launch keeps its working-directory choice, its prompt to try a newer model and its rate-limit nudge away as
far as it can (see "Codex" in `docs/product/per-agent-launch-specifics.md`), so they hold messages only when one comes
up all the same; no setting of Codex hides its usage-limit prompt (measured on Codex 0.167.0). While such a
screen is up the session reads as *waiting for the user* and raises its hand (see "What the statuses are derived from"
in `docs/product/session-statuses.md`) — except Claude Code's three views of its background agents
(`claude_agent_list_focus`, `claude_subagent_view`, `claude_agents_view`), which show it *dormant* and raise no hand (see
"Dormant" in `docs/product/session-statuses.md`), and a view the person opened themselves over the conversation (a
list of commands, a picker, a help screen, where a provider marks its screens so), for which the session keeps the
status it had, raises no hand and has nobody told that it waits, while its messages are held all the same; the moment its screen no longer shows one, the queue is written,
oldest first, and the hand comes down. Octoboard never answers such a screen: the user does, in the session's conversation view. A client's
`send_message` request meanwhile is queued like any other message, not refused.

**And while an interrupt is typing into the session.** While `interrupt_session` sends its keys into a Claude Code or
Grok Build session whose input box it finds on the screen, and clears what the agent puts back in its input box,
everything Octoboard has to write into the session is queued, so that nothing joins the restored prompt, and the queue
is written as soon as the interrupt is done (see "The input box afterwards" in `docs/product/interrupting-turns.md`). It
lasts no longer than the interrupt takes to answer, raises no hand, and is not reported in `writes_held`.

**And for a moment after a Grok Build error.** When a Grok Build session's hooks report that its agent stopped on an
error (`StopFailure`, or a notification of type `agent_error`), what Octoboard writes into it is held for 2 seconds, or
until a prompt is sent there if that comes sooner, since Grok may be drawing its usage-limit screen. After that the
screen holds the messages if it is up, and they go in otherwise. This hold alone raises no hand. An error of a
subagent's, or of another agent, holds nothing.

**And after a turn stopped on the account's usage limit.** From the end of a failed turn, Octoboard holds what it writes
into the session while it reads whether the account's usage limit stopped the turn, and goes on holding it if it did,
until the account's quota has recovered, a turn the held messages did not start ends without failing, or the session
gets a new process. The user's own messages from a client go past it. See
`docs/product/messages-held-after-a-usage-limit.md`.

There is a second way a message Octoboard accepted does not arrive. If the agent stops taking input
part way through a write, part of that message is left sitting in the session's input line. Whatever
Octoboard writes next would be run together with it, so that message and everything queued behind it
are dropped rather than delivered spoiled. A message written while the draft is stashed is the exception: the session
then holds Octoboard's later writes, so only that message is lost (see "A message only partly written while the draft
is stashed" in `docs/product/draft-preservation.md`), and nothing below applies to it.

Octoboard does not try to repair the line. The damage is expected to be bounded on its own — the next message written
into the session closes the leftover fragment and goes in with it — so the cost would be one spoiled message rather than
a session that stays unusable, and that is the better of the two: refusing to write until something proved the line was
clean would stall a console's whole orchestration on a signal nothing can give. A partial write has never been seen to
happen, so neither has this bound been seen to hold.

The loss is reported rather than passed off as delivered, but not to everyone: the sender whose own
call ran into it is told (a report fails, and its session is *not* archived), while a sender whose
message was already queued behind it is not. What covers those is the `queued_messages_dropped` notice the user gets,
which names the session and tells them to look at it before anything else is sent.

**What the owners' tools report.** Every session record the session tools give (see "Session records" in
`docs/product/what-every-session-reads.md`) carries `queued_messages`, the number of messages queued for the session and
not yet written — what is kept for an interrupted session until its resume included (information, and for an owner
the reports and notices), each piece counted once — and
`writes_held`: `null`, or, for a running session that holds what is written to it whatever its `status` reads, an object
with `reason`, an `explanation` in prose, and, for `agent_dialog`, the screen's code in `dialog`. A session held only
because its agent reported it is waiting for the user — at a permission prompt or a question — carries `null`: its
`status` says so. When several holds apply, the first of these is reported:

| `reason` | The hold |
|---|---|
| `starting` | The agent has not yet signalled that it is past its startup screens, so its trust confirmation may still come — or, for Claude Code, has sent its first hook report but does not yet have bracketed paste on (see above). |
| `trust_confirmation` | Its folder-trust confirmation is up and has not been answered. |
| `agent_dialog` | It is showing a screen only the user can answer (above). |
| `agent_action` | Codex's terminal title says it is waiting on the user, or a status report of the program in its terminal does where its agent's provider declares that its reports say so (see "What reports can say beside an agent's hooks" in `docs/product/program-status-reports.md`). |
| `agent_error` | The moment after a Grok Build error (above). |
| `sharing_change` | It is being restarted for a change of its account's sharing of the default configuration, and is resumed on its conversation afterwards; what is queued for it is written into the resumed process (see "When a change is carried out" in `docs/product/sharing-the-default-configuration.md`). |
| `handoff` | It is being handed off to another agent. |
| `usage_limit` | Its last turn stopped on its account's usage limit (see `docs/product/messages-held-after-a-usage-limit.md`). |
| `submission_uncertain` | Codex's private app server did not confirm taking a message, into the running turn or Codex's own queue; later messages wait up to three seconds or until another submitted prompt, whichever comes first (see "A message whose acceptance is uncertain" below). |
| `unsent_message` | A message written into it was not confirmed sent, and its submit key is still to be retried (see "A message written but not sent" below). |

An input-box, unconfirmed-edit or draft-preservation hold — a draft being stashed or restored, or a partly written
message — is not included in `writes_held`. When no other listed hold applies, that field can be `null` while
`queued_messages` still counts messages waiting for safe draft preservation, confirmed edits or the end of such a hold,
or, on a Codex session whose messages go through Codex's private app server, for Codex to take them (see "Messages
through Codex's private app server" below).

## Messages through Codex's private app server

On a Codex launch with its private app server (see "Codex's private app server" in
`docs/product/per-agent-launch-specifics.md`), Octoboard hands each message to that server for the session's
conversation instead of typing it into the terminal: the server steers it into the turn the conversation is running,
or adds it to Codex's own queue (see "When it runs" below). The composer is not read or touched: what the user has in
it — multiline text and long collapsed pastes included — and the cursor stay as they are, and nothing of it is
submitted with the message, whether the session is idle, mid-turn or past a cancelled turn, and before the user has
submitted a first prompt too. This holds for every message Octoboard delivers, whoever sent it: a client's own message
(a composer queue's Send now included), an owner's instruction, a report, a notice of Octoboard's own, a message with
images.

**When it runs.** A message sent while the conversation runs a regular turn is steered into that turn, as a message
the user types into Codex's terminal and submits with Enter is: it does not wait for a turn of its own. Codex hands it
to the model at the turn's next step — at once while the model is writing its answer, once the command ends while a
command runs — and the terminal shows it in the conversation as a user message then (measured on Codex 0.167.1). A
message is steered only when both of these hold:

- Octoboard reads the session as *working* from its own hooks. Once Codex's `Stop` hook has reported the turn's end, a
  message is for a turn of its own, even though Codex still reports the turn running while its `Stop` hooks run, so a
  message sent when the session is idle (a composer queue's "when idle" message, say) is queued.
- Codex reports the conversation active with its latest turn in progress, and nothing waits in Codex's own queue.

Otherwise the message goes into Codex's own queue. That is so in an idle session; while anything already waits in
Codex's queue, Octoboard's or the user's, which a steered message would overtake; during a review or compaction turn,
which Codex does not steer; when the turn ends just as the message is steered, which Codex refuses, taking nothing in;
and while Codex does not report the turn it runs, as on a new conversation that has not recorded a turn yet. A steered
message does overtake what the user queued with Tab in Codex's terminal: that waits inside the terminal, where the
server cannot see it, and a message the user submits there with Enter mid-turn overtakes it the same way. What becomes
of a steered message when the turn is cancelled is in "After a cancelled turn" below.

In an idle session a queued message runs at once, as a turn. Mid-turn, Codex runs it as a turn of its own after the
running one. A queued message never overtakes anything queued before it. Codex itself starts an item added to an idle
conversation only when its queue was empty; one added behind items a cancel left queued waits there (measured on Codex
0.166.0). So after adding a message to a queue that holds items ahead of it, Octoboard starts the queue's first item
when that item is one of its own — Codex then runs the rest in order, one turn each, the new message among them — and
starts nothing when the first item is someone else's, which leaves the message waiting behind it. Octoboard's own
messages keep the order they were sent in.

**After a cancelled turn.** Codex leaves what its queue holds there past a cancel, and does not run it by itself. After
every cancel that stops a turn — an owner's `interrupt_session` (see "Messages during an interrupt" in
`docs/product/interrupting-turns.md`) or the user's own cancel in the terminal (Esc, which Codex reports with its
`Interrupt` hook event) — Octoboard looks at the queue of the session's own conversation and, when the first message
waiting there is one of its own, starts it. Codex runs what follows it in the queue after that turn, as after any turn,
so they run as turns of their own, one after another. A message whose acceptance was not confirmed (see "A message
whose acceptance is uncertain" below) counts as one of Octoboard's own there. Octoboard starts nothing when none of its
own messages wait there, and nothing when a message someone else put into the queue is ahead of its own: it never
starts a message it did not queue, nor its own ahead of one. The cancel's hook event and an owner's interrupt each
start the queue. A second start within about 10 seconds of one reads whether the conversation is running a turn: while
it is, or when that cannot be read, it is the same cancel's second start and starts nothing more; a conversation idle
again has had a cancel of its own since, and its queue is started as after any cancel. Codex's terminal does not put the user's own mid-turn input
into this queue (measured on Codex 0.166.0: Enter steers it into the running turn, Tab queues it inside the terminal),
so in practice only Octoboard's messages are there. The interrupt key of an owner's `interrupt_session` is never
delayed by any of this: the queue is looked at only once the key is in.

A message steered into the cancelled turn is not in Codex's queue: the cancel throws it away unless the turn had
already handed it to the model, as it does with what the user typed into the turn in the terminal (measured on Codex
0.167.1). It is not started after the cancel, nor written again, nor counted as waiting in Codex's queue; an owner's
interrupt counts it with the messages Octoboard wrote into the session during the turn, which its note says to resend
if they still matter (see "Messages during an interrupt" in `docs/product/interrupting-turns.md`).

**What still holds it.** The holds in "Messages held until a session can take them" above apply as they do to the
terminal: such a message waits while the session is being stopped, while its trust confirmation may be up, while it
shows a screen only the user can answer, and under the other holds listed there. The draft-preservation checks and
their grace period (see `docs/product/draft-preservation.md`) do not apply, and nor do the checks of "A message written
but not sent" below.

**Which conversation it goes to.** Always the session's own, identified once and kept while its process runs: on a
resume, the resumed conversation; on a new session, the first conversation of the user's that the server reports
starting. That can come before the user's first submission, so an automatic message can be the session's first prompt. A
daemon that takes a running session over after a restart (see "Codex's private app server" in
`docs/product/per-agent-launch-specifics.md`) identifies it again: the conversation of the session's recorded agent-side
id when it has one; without one, as below, the user's conversation the server has loaded when a message is written, or
the next one the server reports starting. Codex's ephemeral conversation for generating a title, its sub-agents'
conversations, and further tasks the user opens or creates in Codex's agent command center never receive the session's
messages: even while the user has switched to another task there, they go to the original conversation.

**Before the session's own conversation is known:**

- While the server has loaded no conversation the session could own — its trust confirmation still up, the terminal
  still starting, or the agent command center open with no task — the message waits in the session's queue, and is
  tried again every 2 seconds, and as soon as the server reports the session's conversation started.
- The message goes through the guarded terminal delivery instead, with its draft checks and grace period (restarted
  once after the server held it back, as "The draft grace period" in `docs/product/draft-preservation.md` says), when
  the server cannot be reached, a request to it fails, or
  the session's conversation cannot be told apart: several conversations the user started are loaded, or
  conversations are loaded none of which the user started. Each message is judged on its own, so the next one tries
  the server again.

**Once the session's own conversation is known**, a message never goes into the terminal, which may be showing another
task of the agent command center. Codex's server unloads the original conversation a while after the terminal has
switched to another task (two to three minutes, measured on Codex 0.166.0). A message for a conversation that is not
loaded has the server load it again (`thread/resume`, naming only the conversation, so its settings stay as they are),
which also runs what its queue already holds. When that fails, or the server cannot be reached or does not answer, the
message waits in the session's queue and is tried again every 2 seconds. So does a message the server answers is
overloaded and to retry later ("Server overloaded; retry later." in Codex 0.166.0), whether to steering it, to adding it
to the queue or to the reads that tell whether there is a turn to steer it into: that answer takes nothing in, and the
message does not fail; tried again, whether it is steered or queued is decided afresh. The same goes for a message Codex
took into its queue but whose start it answered with that reply (see "A message whose acceptance is uncertain" below):
it waits there and is tried again every 2 seconds; tried again, it is started where it waits in Codex's queue rather
than added a second time, and once it is no longer there, having run meanwhile, it counts as delivered. When Codex
otherwise refuses to take the message into its queue, the message fails instead of waiting (see "A message Codex's own
queue refuses" below).

**Octoboard's messages from before a daemon restart.** Each message goes into Codex's queue under an id that names the
session's launch, and a later daemon run never gives out an id an earlier one did (unless the system clock was set back
between the runs), so a daemon that takes the session over (see "Codex's private app server" in
`docs/product/per-agent-launch-specifics.md`) knows the messages an earlier daemon run left waiting in Codex's queue as
its own: it starts them after a cancelled turn and after adding a message behind them, as it does its own, and never
takes one of them for a new message. A message a planned restart carries over (see "What is queued crosses a planned
restart" above) keeps its id, so one Codex already holds in its queue is started where it waits rather than added a
second time. Two cases can still run a message twice:

- a message Codex took into its queue but answered as overloaded when asked to start it, still waiting to be tried again
  when a planned restart came, which Codex then ran by itself before the next daemon tried it again: it is no longer in
  Codex's queue to be found, so it is added again;
- a daemon that ends without a planned stop — a crash, or one killed outright — loses what it had queued. A message kept
  for the session's next resume is queued again only by that resume, under the new launch's id, so a copy Codex still
  holds is not recognised and the message can run twice.

**A server that has exited** keeps the message queued, whether or not the conversation is known: the session's
terminal ends with its server (see "Codex's private app server" in `docs/product/per-agent-launch-specifics.md`).

**Messages that wait.** While a message waits for Codex to take it — the session has no conversation yet, its
conversation could not be loaded again, or the server could not be reached, did not answer or answered that it is
overloaded, steering the message, adding it or starting it — its sender is told it
was queued, `queued_messages` counts it, and `writes_held` reports nothing for it. Once messages have waited about
30 seconds, every client is sent the `provider.codex.messages_held` notice about the session, once per wait. The window
shows it as a toast (see `docs/product/toasts.md`): messages for the session are waiting because Codex is not taking
them yet, and Octoboard sends them once it does and types nothing into the terminal meanwhile; the toast names no
cause. When a message goes in, the terminal takes it, or Codex refuses it or does not confirm taking it, the wait ends
and the notice is withdrawn (`session_notice_withdrawn` with that code), as it is when the session's server stops,
which it does when the session ends; the window leaves a toast it is showing as it
is.

## Messages through an extension's channel

An agent whose provider runs an extension inside the agent's process can take Octoboard's automatic messages through
that extension instead of its terminal: the extension sends each as a user message, by the agent's own means, so
the user's draft can stay in the input box. Pi uses this channel for plain-text messages, at idle and while it
works. After Escape, a queued message that Pi restores to the editor is held again by Octoboard when the extension
can remove the full returned text and preserve the user's draft. The channel follows these delivery rules:

- A message is held until the session can take it, by the same rules: a frozen terminal, a trust confirmation or a
  dialog on the screen holds it in the session's queue before the channel is tried.
- A message the extension reports the agent took is delivered. Whether it joins the running turn or waits for its end
  is the agent's own treatment of a user message sent that way.
- A message the agent refuses fails as one Codex's own queue refuses does ("A message Codex's own queue refuses").
- A message the extension was handed and reported nothing of is one whose acceptance is uncertain ("A message whose
  acceptance is uncertain"): it is not written into the terminal, where a second copy could run.
- An extension that is reloaded, or started again by its agent, is never handed a message the one before it was
  handed and reported nothing of: the first may have sent it, and the second cannot know. Such a message is uncertain
  too, and is not sent again.
- A message the agent took and then gave back unsent (a turn cancelled while it was held) is written again, as
  "Messages held until a session can take them" says of a channel.
- An extension that connects while its session is still starting is told to ask again, and is served once the
  session runs.
- While no extension is connected, or it does not take a message in time, the message is written into the terminal as
  it would be without a channel: an extension that failed to start, crashed or was turned off costs the session only
  the channel, never a message and never the session. The same holds for a session started under an earlier build
  whose process holder knows no channel.
- A message with images, and a slash command sent as a command, go into the terminal.

A daemon that restarts while the session runs serves the channel again once it has adopted the session; a message
not yet handed to the extension when a planned stop begins stays in the queue for the next daemon, as any queued
message does.

## Messages through OpenCode's private server

Slash commands and image messages use OpenCode’s terminal path. See `docs/product/slash-commands-and-image-messages.md` for its completion and attachment behavior.

Octoboard starts a private OpenCode server with the terminal attached. A plain-text message for a known conversation
can go through the server and steer a running turn. OpenCode owns an accepted prompt after an interruption and can
send it to the model with the next prompt. Octoboard leaves it in that queue. The terminal path is used while the
native conversation is still unknown and for messages that need a terminal.

## A message whose acceptance is uncertain

A message Codex steers into the running turn counts as accepted once Codex answers the steer. Octoboard adds every other
message to Codex's queue and then, while the message is still queued and the queue's first item is one of Octoboard's
own, asks Codex to start that first item (see "Messages through Codex's private app server" above). A message gone from
the queue by then, or waiting behind an item someone else queued, counts as accepted. Codex refuses to start an item it
has already started or will run after the running turn, so a refused start is judged from Codex's queue, not from the
refusal's wording: the message gone from the queue, or still in it behind a running turn, counts as accepted; a
conversation the server has unloaded meanwhile is loaded again, which runs its queue, and judged once more; a
conversation that reads idle is read again for up to 2 seconds, since Codex reports a turn it has just begun as running
only a moment later; still in it with no turn running after that, or a queue that cannot be read then, leaves its start
unconfirmed — unless Codex refused the start as overloaded ("Server overloaded; retry later."), in which case the
message is not uncertain but waits in Codex's queue to be started again (see "Messages through Codex's private app
server" above).

If Codex may have accepted a message but that cannot be confirmed — the connection to the server lost after the request
to steer or queue it went out, an acknowledgement without the queued message's id, or a start left unconfirmed as above
— Octoboard never sends that message again automatically, by steering, through the queue or the terminal. Nothing is
written into the composer. Later messages remain queued for three seconds, and are then written, or until the agent
reports another submitted prompt, whichever comes first; the hold is reported as `submission_uncertain`. The user should
check the conversation before retrying manually, since the message may already be queued or running. This uncertainty
does not discard the later messages and is distinct from a partial terminal write, which drops the affected queue as
described above.

The sender whose own message it was — a client's `send_message` request or a question set's answers
(`submit_question_set`) included — is answered with the error `message_acceptance_unconfirmed`, naming its agent
(`agent`): the agent did not confirm accepting the message, which may already be queued or running and will not be
sent again, so it is not to be sent again before the conversation is checked. A sender whose message was queued behind
it is told it was queued. What a reporting session is told is in `docs/product/reporting-to-owners.md`.

A message Octoboard sends on its own account is taken as possibly delivered when it ends this way, not as undelivered:

- a message forwarded during a handoff, or the handoff's first work prompt, raises no `handoff_messages_dropped`
  notice (see "Messages for the original during a handoff" and "When a handoff fails" in
  `docs/product/handing-off-sessions.md`);
- a message whose turn is spared a synthesised report — the outcome message of a session request, the message telling
  a relaunched session which processes its restart ended, the message of an automatic account switch — still spares
  that turn, so a report for it is not synthesised twice;
- a session being told of a change of its owner is not owed the notice again at its next launch (see "A change of
  owner told at the next launch" in `docs/product/changing-session-owners.md`);
- a session being told of a branch or process transfer is not named in the transfer's `note` as one the caller is to
  tell itself (see "Transferring branches between sessions of an owner" in
  `docs/product/branch-responsible-session.md`);
- the summary `bind_to_session` delivers as the caller's first report counts as that report, and the caller is told
  not to report it again (see "Setting a parent for an independent session" in
  `docs/product/changing-session-owners.md`);
- an automatic retry of a turn stopped at its model's capacity counts as sent, so the wait for it is not ended with
  the held report (see "When the selected model is at capacity" in `docs/product/turns-hooks-do-not-report.md`).

Every client is sent the `message_acceptance_unconfirmed` notice about that session, naming its agent (`agent`),
provided the session's process that was written to is still running. The window shows it as a warning in the error alert
(see "Notices to acknowledge" in `docs/product/error-alerts.md`) titled "Message not confirmed", naming the session and where it is: the agent did not
confirm accepting a message Octoboard wrote into the session, and the user is to check the conversation before deciding
whether to send it again. Its details add that the message may already be queued and will not be sent again, and that
later messages are held for at most three seconds or until another prompt is sent. The alert, and the error a client's
request is answered with, is a known failure with no remedy beyond its own text, not an unexpected one.

## A message Codex's own queue refuses

Once the session's own conversation is known, Octoboard asks Codex to add each message it does not steer to that
conversation's queue. A steer Codex refuses takes nothing in, and the message is offered to the queue instead (see
"Messages through Codex's private app server" above). Codex takes a message into its queue even for a conversation it
has unloaded (measured on Codex 0.166.0), so a refusal of that request is about the message itself. Such a message
fails:

- It is not sent by any route: not tried again through the queue, and not written into the terminal. Nothing is
  written into the composer.
- The messages queued after it go on as usual; nothing behind it is held or dropped.
- The sender whose own message it was — a client's `send_message` request or a question set's answers
  (`submit_question_set`) included — is answered with the error `message_refused`, naming its agent (`agent`) and
  giving Codex's reason (`detail`): the agent refused the message, so it was not sent. A sender whose message was
  queued at the time is told it was queued and learns nothing more from its own call; the notice reports the refusal.
- Every client is sent the `message_refused` notice about that session, with the same `agent` and `detail`. The window
  shows it as an error alert (see `docs/product/error-alerts.md`) titled "Message refused", naming the session and
  where it is: the agent refused a message Octoboard wrote for the session, so it was not sent. Its details add that
  later messages are still sent, followed by Codex's reason, shown as raw text under **Error details** (see "Names and diagnostic details" in `docs/product/error-alerts.md`). The
  alert, and the error a client's request is answered with, is a known failure with no remedy beyond its own text, not
  an unexpected one.

A message Octoboard sends on its own account that ends this way is undelivered, as for any other failed write, except
that a message forwarded during a handoff, or the handoff's first work prompt, raises no `handoff_messages_dropped`
notice, since the refusal has already been shown as `message_refused` (see "Messages for the original during a
handoff" and "When a handoff fails" in `docs/product/handing-off-sessions.md`). What a reporting session is told is in
`docs/product/reporting-to-owners.md`.

## A message written but not sent

Claude Code can take a message Octoboard writes and still not send it: the text stays in its input box and no turn
starts. Invisible characters are one cause, which their removal above is there to prevent; anything else that leaves a
message unsent is caught the same way. Codex on a Windows daemon host can leave a message in its input box too (see
"Codex on a Windows daemon host" below).

**The check.** When Octoboard writes a message into a Claude Code session whose agent is at its prompt — whichever
status it shows there, not mid-turn — it waits up to about three seconds for the agent's hooks to report
a prompt sent (`UserPromptSubmit`). On a Windows daemon host the first message of a launch — a new session's, a resumed
one's or a relaunch's, written before the agent has reported any prompt in that launch — is given three times as long,
about nine seconds, since the launch's first hook starts cold there; later messages get the usual wait. This applies to every message Octoboard writes: an owner's instruction, a report,
shared information, the answers to a question set, with images or without, the instruction `resume_session` hands over
or the prompt to continue after an account switch when it is written rather than given as the launch prompt, the
messages of a transfer or a handoff, and a client's own `send_message` request. A message that was queued is checked
the same way when it is finally written. When several queued messages are written in one go, the agent's status at each write
determines which check applies. Once the agent reads as working, the mid-turn queue report wait in "Messages held
until a session can take them" applies to later text writes. If the agent is already back at its prompt when the next
message is written, that message gets the prompt check described here.

- With the report in time, the message counts as delivered.
- Without it, the message is taken to be waiting in the session's input box: it is **left unsent** — unless one of the
  screens that hold messages came up while it was written, which is told apart as in "A message a dialog discarded or a
  view took" below.

A prompt Claude Code submits to itself does not count as a prompt sent: a completion notice (a `<task-notification>`
or a subagent's hand-back; see "How Claude Code's list is kept" in `docs/product/background-tasks.md`), or a message from another
Claude session, which arrives like a hand-back in an `<agent-message from="…">` block. Such a prompt neither confirms
a message written during the wait nor lifts the hold below. Any other prompt counts, whoever sends it.

**Codex on a Windows daemon host.** There the terminal hands Codex a paste as typed keys, and Codex reads an Enter
that arrives in the same burst as a line break in the text, so a message written together with its Enter would stay in
the input box. So Octoboard writes the message's paste alone, and its Enter only once Codex has caught up with the
paste: its input box shows the whole message (compared without whitespace, so wrapping does not count; for a message
too long for the box, its last 40 characters or more; for a large paste, Codex's `[Pasted Content <n> chars]` naming
the message's length; and nothing else, where the message went into a box found empty, so text the user typed
meanwhile holds the Enter back), and after that the box has held still for the settle window (250 milliseconds). Only
the box counts, not the rest of the screen: mid-turn, Codex redraws its spinner and status line all the time. It waits
up to **15 seconds** for that, not counting the time no input box is recognised on the screen at all. Octoboard reads
the box above each footer Codex draws in its ordinary states with its default keys and status line, down to very
narrow terminals, including the "tab to queue message" footer Codex shows while a turn runs a tool with the message in
its box, and while its transcript is scrolled back (see "The draft grace period" in
`docs/product/draft-preservation.md`); the uncounted time is a fallback for a screen whose footer Octoboard does not know. That allowance is only
for a message written into a box found empty; its unrecognised time has a cap of its own, **10 minutes** in all,
during which the session's queue waits and the session does not count as idle, and the wait ends at once if the
session ends, is being stopped or is archived. If the box never shows the message within those caps, no Enter is
pressed and the message is **left unsent**, as below. After the Enter, an input box that empties counts as the message
sent, as does one no longer recognised on the screen, so no Enter goes into whatever took its place. Enter is pressed
once more only when the first became a line break: the box's rows changed, end in an empty row below the whole
message, and the box held still so. A box the Enter did not change is waited on, not pressed into again. If neither
comes within 15 seconds of an Enter, or the box still holds the message after the second, the message is left unsent,
but its Enter has had its chance: no further Enter is pressed for it. This applies to every message Octoboard writes
into such a session's conversation view, mid-turn or at its prompt; a message that goes through Codex's private app
server (see "Messages through Codex's private app server" above) is not written into the terminal, so none of this
applies to it.

**A message that went elsewhere.** For a provider that declares an empty input box after an unconfirmed write to mean
the message went elsewhere (none of the released agents does: an empty box there may be a message sent whose report is
late), where the check above ends with no prompt reported and the session's input box reads empty off a whole frame,
the message is in neither the conversation nor the box: it went elsewhere (into a
dialog Octoboard does not recognise, say, as OpenCode's are below 40 columns) and may be lost. It is not left unsent:
it is not written again, no submit key is retried, and nothing holds the messages queued behind it, which are written
and checked as it was. Every client is sent the `message_not_delivered` notice about that session, naming its agent and
carrying the message's text, shown as an error alert titled "Message not delivered", which says the message went
elsewhere and may be lost and tells the user to send it again if it is still needed, with the text below to copy. Its
sender, where it waits on that write, is answered with the error of the same code, saying the message was not delivered
and may be lost, never that it is in the input box or that it must not be sent again, so the sender may send it again;
a sender already answered that the message was queued or written is told the same in a note of Octoboard's own. Where
the agent reports sending the message after all within 10 minutes (a report late on a loaded host), the notice is
withdrawn and the sender told that it ran. A box that cannot be read off a whole frame, or is not found on the screen (a dialog drawn
over it, as OpenCode's session list covers its whole box at 30 columns), tells nothing: the message is left unsent, as
below, and no submit key is retried into a box not read.

**What a message left unsent does:**

- Its text is not written again or put back in delivery's queue: it is already in the session's input box. A message of
  a session's composer queue comes back to its row there, marked Not delivered, to be sent again from there (see
  "Messages that come back" in `docs/product/composer-queue.md`).
- Every client is sent the `message_not_sent` notice about that session, naming its agent, provided the session's
  process that was written to is still running when the check ends; with `queue: "back"` where the message is back on
  its composer queue's row, which raises no alert. Otherwise the window shows it as an error alert (see
  `docs/product/error-alerts.md`), naming the session and where it is:
  - For a message the check above left unsent the notice carries `submit_retry: "once"`, and the alert, titled
    "Message not yet confirmed as sent", says the agent has not confirmed sending the message, as a warning rather
    than a failure (see "Notices to acknowledge" in `docs/product/error-alerts.md`), and that Octoboard will press its
    submit key once more after three seconds, without pasting the text again, but only if the input box holds nothing
    but the message. The user is told to answer pending dialogs first and check the automatic retry; if the message
    still waits in the composer, press Enter without pasting it again.
  - Without `submit_retry` the message is **left in the input box whole**, nothing more to be tried for it: the alert,
    titled "Message not sent", says the agent did not send the message, so it was not delivered, and that later
    messages are not held for it, and tells the user to send the message again and remove it from the session's input
    box if it is still there. This is sent for a Codex message left in its input box on a Windows host (its Enter held
    back, or pressed and not taken), for a command or a message with images left in the box (see
    `docs/product/slash-commands-and-image-messages.md`), and again for a message whose submit-key retry ended without
    its key (below).
- A message with images that stopped before its last piece is **left in the input box only in part**, told by
  `message_left_in_part` rather than `message_not_sent` (see "Sending images with a message" in
  `docs/product/slash-commands-and-image-messages.md`); it is never counted as sent by a prompt reported after it.
- **What a message left in the input box leaves there is a draft.** Nothing holds later messages for a message left in
  the box whole or in part: the next message takes what it left there as the user's draft, waits on it within its
  grace period, and past it stashes it around itself or clears it first, handing it back by `draft_discarded`, never
  going in joined to it (see "Clearing a draft past the grace period" in `docs/product/draft-preservation.md`). Left in
  the box while a turn ran, it was not taken by the agent either: a cancel does not write it again, and the turn's end
  does not tell it as not taken.
- **The notice is withdrawn** by a prompt the agent reports for the message: every client is sent
  `session_notice_withdrawn` naming the session and the code `message_not_sent`, and the window closes that session's
  alert of it, or drops it from the alerts waiting to be shown. A client not showing the notice ignores
  the withdrawal. While the submit key is still to be retried, any prompt the agent reports after the message
  withdraws it — the message's own report arriving late, or the user pressing Enter. Once the retry has pressed its
  key, only a prompt reported after it that reads as the message's text does: another may be the user's own, sent
  while that Enter did not take. Where no prompt is reported and the input box still holds exactly the message about
  three seconds after the press, the message is taken as left in the box whole. A message left in the box whole, and
  one whose retried key has not yet told what became of it when another message is marked unsent, are from then on
  found only by their text: should the agent report sending one within 10 minutes (the user sent it from the box), its
  notice is withdrawn, with no `detail`, and a composer queue's message is taken out of the queue as having run after
  all. A `message_left_in_part` is never withdrawn by a prompt.
- While its submit key is still to be retried, later messages wait until the agent reports another submitted prompt or
  the single submit-key retry is attempted. If a prompt has already been reported, Octoboard skips the retry. Otherwise,
  three seconds after the message was marked unsent, it presses Enter once, but never where the Enter could send the
  user's text with the message. If anything has been typed into the session since the message was written, there is no
  retry at all. Otherwise the input box must read, off a whole frame, nothing but the message itself (compared without
  whitespace, so wrapping does not count), Claude Code's placeholder for a long paste (`[Pasted text #1 +24 lines]`) or
  nothing at all, except where the provider declares that an empty box means the message went elsewhere (below): there
  an empty box holds no message to send, and the Enter would act on whatever took it; until it does, the retry waits
  for a later look, for 30 seconds after the message was marked unsent at most. A retry that ends without its key, for
  typed keys or that bound, leaves the message in the input box whole and sends the `message_not_sent` notice again
  without `submit_retry`. A recognised dialog or trust confirmation must clear first. Once the attempt is made, the
  hold clears even without another submitted-prompt report, and later messages can proceed under the other holds
  above. If writing the submit key fails, every client is sent the `submit_retry_failed` notice about that session,
  naming its agent and carrying the failed write's reason. The window shows it as a warning in the error alert, titled "Submit not
  confirmed", saying the agent has not confirmed sending the message and Octoboard could not press Enter again, and
  telling the user to check the input box and, if the message is still there, press Enter without pasting it again.
  The key is not retried again and the message is not written again.
- A message left unsent after its draft was put in the agent's native stash (see "Draft preservation has a bounded
  wait" in `docs/product/draft-preservation.md`) still counts as sent for the draft's protection: restoring the stash is the agent's, and the user's own
  send of the message, which brings the draft back, ends the protection. No agent both uses a native stash and has its
  submit key checked as above today, so this case is not reached yet.
- The hold belongs to the session's process that was written to and ends with it, as its queue does: a session resumed
  later starts without one.

**What the sender is told.** A sender whose own message was left unsent is told it was written into the session's input
but its agent did not send it to the conversation, so the session has not read it; that the user has been told; and that
it must not send it again. The same is said of a message a view of background agents took (see "A message a dialog
discarded or a view took" below), and the tools' wording names both: the message is in the input box, or went to a view
of the agent's background agents. How each tool words this, and what follows from it, is with the tool: the owner's
`instruct_session` in "The console session's tools" in `docs/product/hub-orchestration.md`, `report` in
`docs/product/reporting-to-owners.md`, the `inform_session` tool in `docs/product/information-between-sessions.md`,
`transfer_session` in "Handing a session to another owner", `release_session` in "Releasing a session from its owner"
and `bind_to_session` in "Setting a parent for an independent session", all in
`docs/product/changing-session-owners.md`. A sender whose message arrives while the session is held behind an unsent one
is told it was queued, as for a session that cannot take a message. A sender already told its message was queued learns
nothing more if that message is later left unsent; the notice is what reports it.

**A client's `send_message` request** (the daemon's client protocol) to a Claude
Code session at its prompt is answered once the check has ended — the second one too, for a message a dialog discarded
and that is written again in the same delivery (see "A message a dialog discarded or a view took" below) — not as soon
as the message is written. A message left unsent is not refused: the client is still answered with success, and, like
every client, gets the `message_not_sent` notice.

**What is not checked:**

- A message written mid-turn follows the queue report, end-of-turn notice and cancel rules in "Messages held until a
  session can take them" above.
- Grok Build sessions, and Codex sessions outside a Windows daemon host: a message counts as delivered once it has been
  written. A Codex message written into the terminal on a Windows daemon host is checked only as "Codex on a Windows
  daemon host" above says. A message Codex's private app server takes counts as delivered once the server has accepted
  it, steered into the running turn or into Codex's own queue, with the acceptance rule in "A message whose acceptance
  is uncertain" above.
- A message written through a native stash whose input recovery remains pending: the recovery rules in "Draft
  preservation has a bounded wait" in `docs/product/draft-preservation.md` apply, and the message is not reported as an
  unsent draft or retried.
- Which prompt was sent, until the submit-key retry has pressed its key. Up to then the prompt's text is not matched
  against the message, and prompts are matched to messages by their count: a prompt the user sends within those
  seconds is taken as the message sent. A retried key that takes effect only after about three seconds, while the input
  box still shows the message, leaves the message taken as left in the box whole, though it went.

**What the check gets wrong.** In two cases a message the agent has in fact queued is reported not sent, with the
notice and the hold that follow, and a `done` report written then archives nothing (see "Automatic archiving" in
`docs/product/reporting-to-owners.md`). The hold can lift when the agent sends the queued message at the end of its
turn, or through the one-time submit-key retry above.

- After "Chat about this" is chosen on a question, Octoboard reads the Claude Code session from its transcript as back
  at its prompt while its agent is in fact still working, so a message written then is checked.
- A background task's completion can arrive during the few seconds' wait. The agent starts a turn on it and queues the
  message just written until that turn ends, and the completion does not count as a prompt sent. This case is inferred
  from how the check works and has not been observed.

## A message a dialog discarded or a view took

While a checked message is written and waited on, Octoboard also watches the session's screen for the screens that
hold messages (see "Messages held until a session can take them" above), so that one which comes up as the message
goes in is seen even if the message's own Enter has taken it down again by the end of the wait. When the agent has not
reported the prompt sent in time and such a screen came up meanwhile, what became of the message depends on the
screen:

- **A dialog that throws the message away** — "Resume this conversation?" at a launch, "Resume from summary", the dialogs
  about the account a resumed conversation belongs to, a notice
  that waits for Enter, "Make auto mode your default permission mode?", the computer-use access request or its macOS
  permissions screen, or the focused list of background agents. Nothing of the message is in the input box. It goes back
  to the front of the session's queue and is written again once the dialog is gone, and, being written again, it is
  checked again. No unsent hold is set. When the message's own Enter has already closed the dialog, it is written again
  straight away, within the same delivery — at most once per delivery, so a dialog that every write brings back cannot
  keep the sender waiting; a dialog still up, or one that comes back, leaves the message queued until it is gone. Every
  client is sent the `message_discarded_by_dialog` notice about the session, naming its agent, provided the process
  written to is still running; the window shows it as a toast (see `docs/product/toasts.md`), not an error alert, titled
  with where the session is, saying the agent showed a dialog while Octoboard wrote a message into the session and
  discarded it, and that the message is written again once the dialog has been answered. A sender is told what its
  message came to: when it was written again within the same delivery, what that second write came to — delivered, left
  unsent, or queued again; otherwise that it was queued, as for a session that cannot take one, which is also what the
  sender of any message waiting behind it is told.
- **A view of background agents** — a subagent's view or the agents view. The message has gone to the subagent, or
  started another background session, so it is not written again: that would deliver it twice. No unsent hold is set;
  the rest of the queue waits until the view is left, as it does behind any screen that holds messages. Every client is
  sent the `message_diverted_by_view` notice about the session, naming its agent, provided the process written to is
  still running; the window shows it as a toast titled with where the session is, saying the agent was showing a view
  of its background agents, so the message went there rather than to the conversation, and asking the user to check
  the session. It does not say the message will be written again. Its sender is told what the sender of an unsent
  message is told (see "What the sender is told" above); a sender whose message was waiting behind it is told it was
  queued.
- **"Resume this conversation?" coming up by itself in an idle session** keeps the message as a draft in the input box
  and starts no turn: that is a message left unsent, as above.

This screen check applies to a message written into a Claude Code session at its prompt. The screen holds above apply
before writes to Codex, Grok Build, and sessions mid-turn.
