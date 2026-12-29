# Standing session notices

A **standing notice** tells the user that a running session lacks something Octoboard would have given it — it
started without Octoboard's additions, its hooks never arrived, its account was last read as logged out — or that the
draft in its input box, or typing held back from it, waits on something that ends by itself, for as long as that holds. It is shown in a banner over the session's conversation view, in every window, whenever the window connects, and
goes when its condition ends or the session's process does. It needs no answer and blocks nothing: the conversation view works
as usual underneath. Why sessions run with less than Octoboard's additions is in `docs/product/launching-without-octoboards-additions.md`.

A successful automatic account switch also raises a standing notice for the new process. The same banner shows each
message that waits on the session's input box (see "Messages waiting on the input box" below) and, on iOS, warnings
about sending messages.

A standing notice is never a toast and never an error alert, in a window that knows it as standing (see "A window
that predates standing notices" below for one that does not).

## The banner

- **Where**: in the selected session's conversation view, floating over the conversation view's top rows, centred, at most the
  conversation view's width less its margins; it covers none of the conversation view around it, and the output under it stays as it
  is. It leads with a warning mark, so its kind is not told by colour alone. The upload notice of dropped files, which
  shares the top edge, stacks under it (see "The upload notice" in
  `docs/product/dropping-files-onto-a-terminal.md`), and the Questions card or its banner, when shown, above it (see
  "Where the card shows" in `docs/product/questions-card.md`).
- **What it says**: a lone notice's summary; with several, how many there are ("3 items to note") and nothing of any one of
  them. It is one line however narrow the conversation view; a summary too long
  for it fades where it is clipped, and the whole summary shows as its tooltip. The summary is the notice's sentence
  without its remedy or its details. Where the notice nests a failure, that failure is worded by its own summary; a
  nested shell-environment capture that timed out, by why it timed out alone; a nested failure the window has no words
  for, by the sentence Octoboard opens such a failure with ("A failure Octoboard has no message of its own for" under
  "Failures shown on the screen" in `docs/product/error-alerts.md`).
- **Details**, on a lone notice, and **All**, where there are several, open a popover listing every notice shown, newest first, after the messages that wait on the input box, with a line between one entry and the next: each with its sentence, then, where it has
  them, its remedy, the failure it nests and that failure's remedy, and its details (the agent's own output, a path,
  the agents a notice is about and why), laid out as a failure's details are elsewhere (see "Names and diagnostic
  details" in `docs/product/error-alerts.md`), with the link a remedy offers where it has one. A notice whose sentence
  already carries its step (an account read as logged out says to log in in the conversation view) gets no further
  remedy line. While the session has a single notice, **Details** is offered only when that notice has a remedy,
  details or a list of what was left out; a lone notice with none has no Details, the banner's line already showing
  all it says. The popover is at most 24rem or 60% of the window tall; past that the notices scroll in it, and are
  then a stop for the keyboard.
- **What was left out** of the session (`items_skipped`): the notice's sentence says how many skills, agents or commands
  were left out, naming the kind where all are of one, those beyond the list counted too; where the daemon does not tell
  the number, as an older one does not, or tells a kind the window does not know, it says only that some were. The
  notice's entry lists them last, 50 at most, and says how many more there are. Each is shown by its name with a badge of
  its kind, the reason it was left out, where it comes from as far as that is known, and the agent's or the system's own
  words on it where there are any; a reason the window does not know reads as left out, and no more.
  - **Where it comes from** is Octoboard's extensions, or the user's or the project's configuration of an agent, named
    with that agent; where a plugin holds the item, the plugin is named too, one of the extension library's by its
    package's name.
  - **One left out because another in the session has its name** shows where the one in use comes from beside where the
    one left out does. Where the one in use is the extension library's, it also says how to use the other instead: turn
    off the one in use, then restart the session; of one in an agent's own configuration, which Octoboard does not turn
    off, it says nothing of switching. Where both come from the same plugin or the same configuration, or where the one
    in use comes from is not known, only the reason and where the one left out comes from are shown. Two standalone
    skills of the library are the exception: each can be turned off alone, so both lines and how to switch are shown.
- **The close button** (named "Dismiss", or "Dismiss all" where there are several) hides every notice the
  banner stands for, in this window only, and the banner goes. Several are dismissed together, as the banner names none
  of them. Nothing is sent to the daemon: other windows keep showing them, and they show again in this window after a
  reload. A notice that arrives later shows the banner again, for itself alone; one raised again — by a later launch, or
  with a new reading — is a new notice and shows even where the earlier one was dismissed.
- **Messages waiting on the input box.** Each message that Octoboard holds back because the session's input box holds
  text or cannot be read is an item of its own in the banner, whoever sent it: the user, another session or Octoboard
  itself. It counts with the notices.
  - **On the banner.** Alone, the banner says that a message is waiting for the input box, with **Details**; with other
    items, only how many there are. **Send now** is never on the banner itself, only in the message's entry of the
    popover.
  - **The entries** come first, next to each other, in the order the messages are written in. Each says whose the
    message is ("Your message"; the session that sent it, by its title; Octoboard; or that the sender is unknown,
    where the daemon can no longer name it or the window does not know the kind), the whole message with its line
    breaks, however long (its mentions, images and files as their chips, a command in monospace), what holds it, what
    to do about it, and the time at which it goes in at the latest, which is the end of the wait in "When the composer
    cannot be cleared" in `docs/product/draft-preservation.md` and does not count down. One behind another says only
    that it goes in after the message before it. The first task a session gives one it starts is that session's. The
    user's own message is the user's, however it begins.
  - **Send now** ends each entry. It sends that message, and those that wait before it with it, in their order; where
    there are any, the entry says so (see "Sending a waiting message now" in `docs/product/draft-preservation.md`). While
    a message is on its way in, its button is busy, and its entry keeps its place until what became of it is known. A
    wait for a reason the window does not know has no button. Focus on a button that goes with its message lands on the
    popover, never on the next Send now; and right after a click or tap on one, or as an entry goes and the next
    moves up in its place, further clicks and taps are ignored until they have stopped for a moment, so a run of them
    never sends the next message too. The keyboard and a screen reader, which act on what has focus, are never held back.
  - **Dismissing** the banner hides these items like the others. The messages go on waiting and are written in their
    time. A dismissed one does not come back as its time, reason or place changes; a message newly held does.
  - **A wait shorter than about two seconds is not shown.** The user's own queued messages are on the session's list of
    queued messages too, with a badge alone (see `docs/product/composer-queue.md`).
- **Archived sessions** show their history in place of the conversation view and have no banner (see
  `docs/product/session-history.md`). A session with no process has no standing notices. On iOS an interrupted
  session with a composer can still show a warning about sending a message.
- **A notice of a kind the window has no words for**, such as one a newer daemon sends, is shown by the daemon's own
  English text, in that text's own direction, and listed the same way with nothing else; alone, it has no Details.
- **In the iOS app** the banner sits above the conversation view and moves the terminal down so its top rows stay
  visible. Its list starts with each waiting message in full, followed by any refusal of the last send, then other
  composer warnings newest first, then standing notices newest first (see "In the iOS app" in
  `docs/product/message-composer.md`). **Dismiss all** closes the displayed items together in this app only. It leaves
  the draft and the queue intact. A dismissal of a standing notice lasts while the app runs.
  A lone automatic account switch or composer warning always has **Details** so even a long message can be read in
  full. Several items share a count and **All**. The list opens under the banner, pointing up at Details or All, and
  scrolls in the space below. At accessibility text sizes the summary takes up to three lines with Details on a row
  under it. A lone notice without Details takes as many lines as it needs.
  A nested failure the app has no words for is said there by the sentence Octoboard opens such a failure with,
  in the summary as in the whole message spoken on arrival, and its English text is a details line of the notice's
  entry in the list (which a lone notice then offers as Details); a notice of a kind the app has no words for is its
  English text, as above. A nonempty list of skipped items opens in the same popover as other details. VoiceOver can
  visit each item separately, including its kind and source when known and any diagnostic text. On arrival it
  announces each name and reason, both sources and any switch guidance for a repeated name where shown, then the
  remaining count. Missing or empty lists add no control or spoken text.

Its controls are compact and take no keyboard focus when pressed, so typing goes on reaching the conversation view.
From the keyboard the banner is a stop of the `F6` cycle while it shows (see "Moving focus between regions with F6" in
`docs/product/moving-focus-between-regions.md`), landing on its first control: **Details** or **All** where it has one, otherwise the close button; when the banner goes
while one of its controls has focus, focus goes back to the conversation view. Where the list goes, the notice left
having nothing for it to show, focus in the list moves to the close button.

**Assistive technology** hears each notice once, as it arrives for the session on screen, through a status
announcement of its whole message, its remedy and details included, and each thing it says was left out with the
reason and, where the list shows them for a repeated name, where the one in use and the one left out come from and how
to switch; where any other item comes from is shown and not announced. The banner's own line is hidden from it, so
nothing is said twice; **All** is described by how many there are ("3 items to note"), and a lone notice's close button by its
summary, so a screen reader that reaches one hears what it opens or dismisses. Notices the session
already has when it is selected, or when the window connects, are read with the conversation view and not announced
apart. An arrival is held while the conversation view is out of reach (a maximized panel, or one floating over it at
768 px and below) or while its session's process cannot be reached, and said once it is back unless it was said
already; one dismissed or withdrawn before it is said is not said. A message that starts to wait on the input box is said
once, without its text, and nothing as its time, reason or place changes. Of several arriving before one is said,
only the newest is.

In the iOS app, where nothing else reads it, the banner's summary is read where it stands as well; there the notices a
session already has are read with its view, and an arrival is held while a panel covers the session's view in the narrow
layout or while its process cannot be reached. A message that starts to wait and a notice that arrive together are said
in one announcement, the message first.

## How long a notice stands

- **It belongs to the launch.** The daemon keeps a session's standing notices with its running process, in the order
  they were raised, and serves them with the session's record, so a window that connects later shows the same banner.
  They are kept in memory only; when the process ends, its notices go with it, and the next launch raises its own.
- **It is withdrawn when its condition ends**, where it has one (see the table below): it leaves the record and every
  window's banner.
- **One notice of a kind at a time.** A notice raised again with the same code, and the same detail where it has one,
  replaces the earlier one in its place in the list.
- **Across a daemon restart**: a daemon that takes over a running session restores the notices its launch had when it
  started, less those withdrawn since: a withdrawal is kept beside the running launch, so a notice withdrawn under one
  daemon stays withdrawn under the next. Only a daemon that ends at the very moment it withdraws a notice can leave
  that notice to come back. A notice raised later in the launch comes back only once the new daemon finds its
  condition again.

## The notices

Each is a `session_notice` marked `standing`, with its `code` and `params`, and the daemon's English `message`. The
session's record lists those that stand as `standing_notices`, each with its `code`, `params`, `message` and `at`, the
time it was raised in milliseconds since the epoch, and `skipped`, what the launch left out, where it tells of that; a
withdrawal is a `session_notice_withdrawn` naming the code. These are Octoboard's own:

| Code | Raised when | Withdrawn |
|---|---|---|
| `launch_enhancements_unavailable` | Octoboard's additions could not be prepared, so the session started as in a plain terminal. It says that the approval chosen in Octoboard is not applied, the agent's own configuration deciding what it may do, and nests the failure as `reason`, `reason_code` and the failure's own parameters, whose words and remedy the banner's list shows | never |
| `launch_retried_plain` | The agent's CLI exited as it started, and the plain launch that followed stayed up. It says the same of the approval; `detail` is what the CLI wrote as it exited | never |
| `hooks_not_received` | A hook was due and none arrived within 30 seconds | when a hook arrives |
| `conversation_id_unknown` | The launch has no conversation id and nothing will report one, so its next start opens a new conversation | when an id is recorded for the session |
| `conversation_record_not_found` | A resume went ahead though the conversation's record was not found, the agent's own resume saying in the conversation view what it finds | never |
| `account_switched_automatically` | The session started on a different account after reaching the original account's usage limit (see "When the switch succeeds" in `docs/product/automatic-account-switch.md`). Resuming on the original account raises no such notice. | never |
| `account_sign_in_unconfirmed` | The user opened the session on an account last read as logged out; `agent`, `agent_id`, `account`, `config_dir` | when a reading finds the account logged in |
| `shell_environment_unavailable` | The login shell's environment could not be read, so the launch ran on a fallback; `cause` is `earlier_capture` or `daemon`, `detail` the capture's failure | never |
| `session_git_hooks_unavailable` | A project session could not be given Octoboard's git hooks; `cause` is `git_too_old` (with the git `version`), `user_configuration` or `other` | never |
| `items_skipped` | The launch left out some of what it was to give the session, so far skills, agents and commands of the extension library and of the user's Claude Code configuration, and for Claude Code and Grok Build the agents of the user's Codex configuration; `agent`, `kind` (`skill`, `agent`, `command`, or `mixed` for several), `count` (all that was left out), `more` (how many of them `skipped` does not list, where any), and what was left out in `skipped`, or for OpenCode may be, where it had not loaded its agents in time; an item there has its `source`, and one whose name another has (`name_repeated`) the `kept`, the source of the one in use, each absent where not known (see "Codex's skills", "Codex's agents" and "Codex's commands" in `docs/product/skills-and-plugins.md`). Raised after `agent_models_unmatched`, so the list shows this one first | never |
| `agent_models_unmatched` | The launch gave the session agents that ask for a model none of this agent's could be matched to, so they run on the model of the agent that starts them, which is what the banner's line says, the agents and the reason being its details; `agent`, and `agents`, each agent with the model it asks for (see "Codex's agents" in `docs/product/skills-and-plugins.md` and "Codex compatibility for Claude Code", "Claude compatibility for Grok Build", "Codex compatibility for Grok Build" and "Claude Code's agents in OpenCode" in `docs/product/compatibility-between-agents.md`) | never |
| `draft_save_unconfirmed` | The agent did not confirm setting the draft aside with its stash key before a message, or the confirmation window ran out before the stash was seen; `agent`. Once no message of the session waits in its delivery queue any more (written, withdrawn or transferred) while the stash is still unsettled, it is raised again in place with `message: "none"`, telling only of the draft the agent may still hold aside, unless the input box then shows text | when the agent reports a prompt sent after it; also, once no message waits, where the input box shows text |
| `draft_restore_unconfirmed` | The agent did not confirm putting the draft back after the message, or the confirmation window ran out after the stash was seen; `agent`. Never beside `draft_save_unconfirmed` | when the agent reports a prompt sent after it |
| `typing_held` | Keys typed while the draft was set aside, which the protection has let go of, have not all been typed in yet: a dialog is up or the terminal is not taking them; `agent` | when they are all typed in, dropped by the user's next key after a partly written message, or a prompt ends the hold |
| `message_waits_on_input` | Shown only by a window that predates the waiting messages' own entries, or with a daemon that does (see "Messages waiting on the input box" above). A message waits on the session's input box past its grace period because the box cannot be read after keys that may have brought text into it, so a view may be hiding it; raised at the first attempt that waits so, one for the session however many messages wait; `agent` | when no message waits on the box any more: the message written (the box seen again, or its 30 seconds over), the next write of the queue held for something else or going by another route, the next attempt to write the queue held before any write (the session not idle, a dialog, a folder-trust screen, an agent error or another hold), or nothing left to write once a message is withdrawn or transferred |

"Never" means for the rest of the launch. When each is raised is in
`docs/product/launching-without-octoboards-additions.md`, "The draft and typing notices" in
`docs/product/draft-preservation.md`, "The launch environment" in
`docs/product/launching-agents.md`, "When the agent or the account cannot open a session" in
`docs/product/opening-sessions.md`, and "Archiving, interruption and resuming" in
`docs/product/archiving-and-resuming-sessions.md`. An agent's own standing notices — what a launch with less left
out, an addition its configuration turns off, a version not measured — are in `docs/product/per-agent-launch-specifics.md`.

## A window that predates standing notices

A window of an earlier build that speaks the same protocol generation receives each standing notice as an ordinary
`session_notice`, as it arrives: it shows it as a toast (see `docs/product/toasts.md`), or, where the agent's provider
marks the notice as one to acknowledge, in the error alert (see "Notices to acknowledge" in
`docs/product/error-alerts.md`), and it shows nothing of a notice raised before it connected.
