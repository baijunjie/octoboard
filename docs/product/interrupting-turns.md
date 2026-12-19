# Interrupting a session's turn

An owner can stop the turn a session it owns is in the middle of, as the user pressing the agent's interrupt key in the
terminal would. The session keeps its process and its conversation and goes back to its prompt, where it reads as
*paused* (see "Paused" in `docs/product/session-statuses.md`), for the owner to redirect it with `instruct_session`. This is not the *interrupted* status: that is a session whose process has
ended (see `docs/product/session-statuses.md`), and an interrupted turn leaves the process running.

## Who can interrupt a turn

- **An owner, through its `interrupt_session` tool.** A console session and a project session that can own sessions — a
  coordinator — get the tool (see "The console session's tools" and "Project coordinators' tools" in
  `docs/product/hub-orchestration.md`); a project session with the worker role does not. It acts only on a session bound
  to the caller: for any other — independent, bound to another session, a console session, or the caller itself — it is
  refused in prose naming who owns it, as `instruct_session` is, and nothing is sent.
- **A client, through the daemon's `interrupt_session` request.** It checks no ownership: any session can be named.
- **The window has no control for it.** The user interrupts a turn by pressing the agent's own key in the session's
  conversation view.

## The call

The tool and the request take one argument, `session`, the session's id, and run the same interrupt. The answer
carries:

| Field | Meaning |
|---|---|
| `interrupted` | `true` when the interrupt key was written and the turn ended within the wait (see "After the keys" below); `false` otherwise, including when there was nothing to interrupt. |
| `status` | The session's status once the interrupt has settled. It can already read *working* again when a message its agent had queued, or one Octoboard started from Codex's own queue (see "Messages during an interrupt" below), started the next turn at once. |
| `note` | Prose saying what the caller is to know (see "What the note says" below). |

Over the control protocol the request is `{"type": "interrupt_session", "id": …, "session": …}` and the reply is
`session_interrupted`, with `id`, `session`, `interrupted`, `status` and `note`. A refusal is an error with one of the
codes below; through the tool it reaches the model as its reason in prose.

## When a key is sent

What happens depends on where the session stands when the call is made:

| The session | What happens |
|---|---|
| In a turn: *working* by its hooks | The agent's interrupt key is sent (see "The keys each agent gets" below). |
| At its prompt — whichever status it shows there (see "Which status a session shows" in `docs/product/session-statuses.md`), including one holding messages after a Grok Build error, after a turn stopped on its account's usage limit or behind a message left unsent | Nothing is sent; answered with `interrupted: false` and a note that there was nothing to interrupt. |
| Already being interrupted by another `interrupt_session` | Nothing is sent; answered with `interrupted: false`. |
| Waiting for the user: its agent's permission prompt or question, a screen of the agent's own that only the user can answer, Codex's `Action Required` title, or a session request of its own waiting for the user's answer | Refused with `session_waiting_for_user`: a key would answer it in the user's place. A session shown waiting only for the answers to its questions in the Questions card is placed by its agent's own status instead (see "The session waits for the user" in `docs/product/questions-card.md`). |
| *Dormant*: showing one of Claude Code's views of its background agents | Refused with `session_waiting_for_user`, under a message saying the user is in that view and a key would go there. |
| Showing a view of the agent's own that the user opened over the conversation (a list of commands, a picker, a help screen), whatever its status | Refused with `session_waiting_for_user`, under a message saying the user has that view open and a key would go there. |
| Showing its folder-trust confirmation | Refused with `session_trust_pending`. |
| Archived or *interrupted*, with no process, still being launched, or not yet past its startup screens | Refused with `session_not_running`. |
| Being switched to another account, handed off, having its branches transferred, given another owner, or restarted for a change of its account's sharing | Refused with `session_busy`. |
| An id that names no session | Refused with `unknown_session` (through the tool, in prose). |
| Any, once the daemon has begun a planned stop | Refused with `daemon_shutting_down` (see "While the terminals are handed over" in `docs/product/planned-restart-and-planned-stop.md`). |

A key is written only while **both** of these hold, checked right before each key: the session reads *working* by its
hooks, and its terminal shows a turn running. The terminal shows it by its title — a running indicator the agent has
sent within the last few seconds (Claude Code's turning half-filled circle, Codex's and Grok Build's braille spinner) —
or, once the agent has reported its status through OSC 7501, by its last report being `working`, however long ago it
came (see "Reports as the sign that a turn is running" in `docs/product/program-status-reports.md`); Claude Code
2.1.322 reports and drops the glyphs from its title. When either fails at that moment — the turn has just ended, or the
terminal does not show it running — nothing is sent and the answer is `interrupted: false`, with a note saying which.
The same goes for a screen of the agent's own coming up just then, and for anything else being written into the
session's conversation view between the check and the key. None of these is an error.

Wherever the sections below go by the title showing a turn running or back at the prompt, the same holds: once the
agent reports its status, its reports say it in place of the title, `working` being a turn running and any other state,
or the record gone, the turn back at the prompt.

## The keys each agent gets

Each key is a write of its own, never joined to a message, and an interrupt never sends a second interrupt key.

| Agent | Keys |
|---|---|
| Claude Code | One Esc. |
| Codex | One Esc. Never Ctrl-C, which at Codex's prompt exits it. |
| Grok Build | Ctrl-U, then Ctrl-C. Grok ignores Esc, and with text in its composer its Ctrl-C clears the text instead of cancelling the turn, so the composer is emptied first. |
| Antigravity CLI | One Esc. |
| GitHub Copilot CLI | Ctrl-C. |
| OpenCode | Two Esc presses. |
| Qwen Code | Ctrl-U, then Ctrl-C. |
| Pi | One Esc. |

**A draft in Grok Build's composer is cleared before the Ctrl-C.** Octoboard reads the composer off the screen and,
while it holds text, presses Ctrl-U one at a time until it shows empty, each press waited for up to **five seconds** to
show in the composer before the next goes in, and the whole clearing for up to **fifteen seconds**, or **a second for
each press** it plans if that is more; a press not seen in that time, or the time running out, ends the clearing, and no
further press is sent. An empty composer, or one that cannot be read, gets a single Ctrl-U. The note says a draft was
cleared, and that Grok may let the user undo the clearing with ctrl+z. When the draft does not clear, or its text cannot
be read back to clear it, no Ctrl-C is sent, and the note says which keys went in.

**Measured with real agents on macOS only.** On a Windows daemon host, where the agents run under ConPTY, it has not
yet been measured with real agents: an interrupt before and after the model has shown output (the input box cleared,
the next message arriving on its own), the time from the cancel to the restored prompt, whether a session sent Esc goes idle
within the five seconds the answer waits for the turn to end (see "After the keys" below), the clearing of a Grok Build
draft, and whether Codex reports leaving `working` through OSC 7501 when Esc cancels its turn.

## The input box afterwards

**Claude Code and Grok Build put the interrupted prompt back in their input box** when the key lands before the model
has shown anything; a message written after that would be sent together with it. So once the title shows the turn has
stopped, Octoboard watches the input box for **three seconds** for that text, or until the turn has ended if that is
later (within the wait below), since the agent may draw it well after its title. Once text shows, it waits up to a
second for the screen to go quiet, since the agent may draw the text over several bursts, and takes what the box then
shows as what was put back; it clears that with Ctrl-U, one press at a time while the screen shows text in the box, and
confirms on the screen that the box is empty.
Each press is waited for up to **five seconds** to show in the box, as for a Grok Build draft above, and the whole
clearing is limited as above; a press not seen in that time, or the time running out, ends the clearing, and text still
in the box then is reported as left. It does so only when the box was empty before the interrupt key and nothing else
has been written into the terminal meanwhile; each press is also held back if the title has stopped showing the prompt
or the agent has started a turn of its own. Once the agent has, the watch ends at once and the box is never pressed: it
is read once, and text in it is reported as left, since it cannot be told from the interrupted prompt.

An agent whose cancel puts the messages it held for the end of the turn back in its input box, unsent (see "Clearing a
draft past the grace period" in `docs/product/draft-preservation.md`), has what it puts back watched for and cleared the
same way, under the same conditions. Where what the interrupt clears begins with the message Octoboard wrote last,
given back at this cancel, it is not lost: it is held, written by nothing until the next message goes into the session and then
right after it, so the agent stays stopped meanwhile; its bound, the cases where the user is told it was not carried out
(`message_cleared_after_cancel`) instead, and what becomes of it while held are in "Messages held until a session can
take them" in `docs/product/message-delivery.md`. Where the box showed only the agent's placeholder for a long paste,
which may stand for that message or for the interrupted prompt, the message is not written again, and the user is told
with `message_cleared_after_cancel` and the message's own text instead (same section). Several messages given back
at this cancel, the box beginning with them in the order they were written in, are held and written again the same
way, and text the user typed after them, cleared with them, is handed back by `draft_discarded`, alone. Anything else
the interrupt clears, such as the interrupted prompt, is not written again. What became of the other messages written during the turn is the note's to say (see "Messages
during an interrupt" below).

- **Text that was already in Claude Code's input box before the Esc** — typed by the user, or a message left unsent
  (see "A message written but not sent" in `docs/product/message-delivery.md`) — is never touched.
- **Text left in the box afterwards** — what the agent put back at the cancel that could not be cleared, text that was
  there before, or a box that could not be found on the screen when last looked at — is reported in the note, which
  asks for the user to clear the input box before anything more is sent.
- The input box is read off the same screen as for draft preservation (see "Draft preservation has a bounded wait" in
  `docs/product/draft-preservation.md`): with faint text left out, so the placeholder Claude Code shows in a fresh
  session's empty box, and its "Press up to edit queued messages" hint while a message waits for the turn to end, do
  not count as text.
- Codex leaves its composer empty after an Esc, and nothing is cleared there.

A cancel the user makes in the conversation view is left as the agent leaves it; only an interrupt made with
`interrupt_session` clears the input box.

## After the keys

Once the interrupt key is in, the answer waits up to **five seconds** for the turn to end. Clearing a draft before the
key, and a restored prompt after it, can make the answer take longer. An input box watched for a restored prompt that
stays empty, as after a cancel once the model has shown output, holds the answer until the three seconds of that watch
have passed, if the turn ends sooner. A turn that ends before its title has turned to the prompt keeps the watch waiting
for the title, within the same wait, and then watches as usual. A turn that ended counts even when a message the agent
had queued starts the next one at once. Both waits, the one for the title and the watch on the box, end once the agent
starts a turn of its own, which is told by the status reading *working* again after the end, or by a prompt its hooks
report sent after the key, which comes from its input box (a message queued by the user, or one Octoboard wrote before
the pause); the box of that turn is never pressed, and text in it is reported as left, once it has settled, or after a
second. For Claude Code such a prompt also counts as the turn's end, but only once its title has shown the cancel, since
its hook fires for a message queued mid-turn too, though the session then reads *working* throughout. Codex's prompt
hook fires when a message is steered, before the cancel, and for Grok Build it is not measured when its hook fires for a
message queued mid-turn; their cancels are told by `Interrupt` and `StopCancelled`, or, for Grok Build, by its title
when no hook fires, and the title gate is measured only for Claude Code. A session that still reads *working* after the
wait is answered with `interrupted: false` and a note saying so, to be checked with `get_session` before it is sent
anything.

The session leaves *working* the way it does when the user presses the key: on Codex's own `Interrupt` hook event, on
Grok Build's `StopCancelled`, or, for the cancels that fire no hook event, from Claude Code's transcript and terminal
title or status reports and from Grok Build's terminal title (see "Cancelling a Claude Code turn" and "Cancelling a
Grok Build turn before its first token" in `docs/product/turns-hooks-do-not-report.md`), or from the status report of
the cancel itself, where the program's reports give the session its status or the agent's provider declares that they
say a cancel (see "From the root record to the session's status" and "What reports can say beside an agent's hooks" in
`docs/product/program-status-reports.md`). Either way:

- the session is at its prompt, its process and conversation intact;
- the interrupted turn is not reported on: no report is synthesised for the owner for it (see "When a session does not
  report" in `docs/product/reporting-to-owners.md`);
- messages Octoboard holds for the session are written once the interrupt is done, and on a Codex session Octoboard's
  messages waiting in Codex's own queue are started, unless a message someone else queued is ahead of them (see
  "Messages during an interrupt" below).

## Messages during an interrupt

**For a Claude Code or Grok Build session, messages are held while the keys go in**, so none joins the prompt the
agent puts back in its input box, and written right afterwards (see "Messages held until a session can take them" in
`docs/product/message-delivery.md`).

**What becomes of the messages written during the cancelled turn** differs by agent, and the note says it, with about
how many messages Octoboard wrote into the session while that turn ran (approximate: a message written just as the
turn began or ended can fall on either side). For Codex, messages waiting in Codex's own queue and messages written
into its terminal or steered into the turn are counted apart, and each kind gets its own sentence, so both can appear
in one note:

- **Claude Code** may already have taken some into the turn it cancelled; the rest stay queued in it and run next, as
  a new turn.
- **Grok Build** keeps them queued and runs them next, as a new turn.
- **Codex, messages written into its terminal or steered into the turn** — on a launch without its private app
  server, or on one with it a message that went through the terminal instead of the server, or one the server steered
  into the running turn (see "Messages through Codex's private app server" in `docs/product/message-delivery.md`): such
  a message is part of the running turn, which the cancel throws away with it. Unless the turn had already acted on
  them, they were not acted on, and the note says to resend whatever still matters. A steered message is neither
  started after the cancel nor counted among those waiting in Codex's own queue.
- **Codex, messages waiting in Codex's own queue** (see "Messages through Codex's private app server" in
  `docs/product/message-delivery.md`): such a message was never part of the cancelled turn, and stays queued past the
  cancel. Once the interrupt has stopped the turn, Octoboard starts the first of its own messages waiting in the queue
  of the session's own conversation, so they run as turns of their own, one after another — unless a message someone
  else queued is ahead of them (see "After a cancelled turn" in `docs/product/message-delivery.md`, which applies to a
  cancel the user makes in the conversation view too). Nothing of this delays the key: the queue is looked at only once the key
  is in. The note says what starting the queue came to:
  - **started:** how many of Octoboard's messages were waiting in Codex's queue, that they were not part of the
    cancelled turn and now run as turns of their own, one after another, and not to send them again. When the cancel's
    own hook event started them first, within about the last 10 seconds, and the conversation is still running a turn
    (or that cannot be read), the call starts nothing more and the note still counts them, giving the larger of what
    that start found and what waits in the queue now. A conversation idle again by then has had a cancel of its own
    since: the call starts the queue as after any cancel, and the note says what that start came to, counting only
    what it found now;
  - **behind others:** how many of Octoboard's messages wait in Codex's queue behind messages someone else queued,
    that Octoboard did not start them ahead of those, and that the session is to be checked with `get_session` before
    they are sent again;
  - **unknown:** the queue could not be read or started, so Octoboard's messages may still be waiting there, and the
    session is to be checked with `get_session` before any is sent again;
  - nothing of the queue when none of Octoboard's messages were waiting there.

  When the session still reads *working* after the wait (see "After the keys" above), the call starts nothing and its
  note says nothing of the queue.

## What the note says

The note is prose for the caller, and says whichever of these apply:

- that there was nothing to interrupt, or that an interrupt of the session is already under way;
- that no key was sent, and why: the terminal does not show a turn running, the agent is showing something only the
  user can answer, something else was written into the terminal just then, or a Grok Build draft could not be read;
- which keys went in when not all did, and why the rest did not;
- that the session still reads *working* after the wait;
- that the turn was stopped and the session awaits its next instruction by `instruct_session`;
- what may have become of the messages written during the cancelled turn, with their approximate count, and for those
  waiting in Codex's own queue, what starting them came to (see "Messages during an interrupt" above);
- that a draft in Grok Build's composer was cleared, which Grok may let the user undo with ctrl+z;
- that the input box still holds text after the interrupt — what the agent put back there at the cancel, or text that
  was there before — which the user should clear before more is sent.
