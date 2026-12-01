# Background tasks a session leaves running

A Claude Code or Grok Build turn can end while work it started is still running in the background. The agent lists that
work, and Octoboard keeps the list as the session's `background_tasks`, one entry per piece of work (`BackgroundTask`):
`id`; `type` and `description` where the agent gives them; `command`, the command line the task runs, where the agent
names one (a Claude Code shell or monitor task; absent for a subagent and for a passive watcher); and `standing: true`
for a task that stands (absent otherwise; see "Standing background tasks" below). While the list holds a task that does
not stand, the session reads as *working in background* (see "Working in background" in
`docs/product/session-statuses.md`). When and how the agent lists the work differs between the two agents.

## How Claude Code's list is kept

The work is a shell command sent to the background (by the user, or by Claude Code
when it runs past the tool's time limit), a Monitor, an MCP tool call still waiting, or a background agent. Claude Code
lists it as the turn ends, and as its background subagents start and stop between turns:

- Every turn end Claude Code reports carries the complete list of what is still running, and replaces the one before; a
  turn end listing nothing empties it. A turn that ends in an error empties it too.
- When a piece of work finishes, Claude Code tells the session so in a turn of its own, started by a **completion
  notice**, and the session reads as *working* for that turn as for any other. A completion notice is either a
  `<task-notification>`, which names the work, so that work leaves the list at once; or a subagent's hand-back, which
  Claude Code 2.1.322 sends when a background subagent finishes and when a subagent resumed with `SendMessage` hands
  back: the subagent's final report in an `<agent-message from="…">` block marked `[Subagent hand-back]`. A hand-back
  names no work, so the list stays as it was until that turn ends. A message another Claude session sends comes in the
  same block without the marker; it is new work, not a completion notice.
- Between turns, while the session is at its prompt, a background subagent's own starts and stops keep the list current,
  since a subagent can wake to its own background work without the session taking a turn. A subagent that starts or
  resumes joins the list; one that stops leaves it, and the rest of the list becomes everything Claude Code reports as
  still running across the whole session at that moment. A subagent's activity never changes the session's status: while
  one works between turns the session keeps reading as *working in background*, not *working*. Inside a turn these
  starts and stops change nothing, the turn's end listing everything. Only a named subagent counts; Claude Code's
  internal helper agents are never listed. A subagent listed because it started carries its description only if an
  earlier report had named it.
- A subagent stop that would leave nothing running takes effect only after about **2 seconds**, so one subagent handing
  over to the next does not make the session flash to another status at its prompt in between; a turn end, a subagent
  starting, or another subagent stop within that time decides the list instead.
- Clearing the conversation with `/clear` does not end work running in the background (measured on Claude Code 2.1.303),
  so the session keeps reading as *working in background*.

## How Grok Build's list is kept

Measured on Grok Build 1.0.77. The work is a shell command sent to the background, a
monitor, or a background subagent; its `type` is `shell`, `monitor` or `subagent` as Grok Build gives it, and its
`description` is the description Grok Build gives the work, or, for a shell command, which has none, its command line.
Grok Build lists it only as the session's own turns end:

- Every turn end carries the complete list of what is still running, and replaces the one before; a turn end listing
  nothing empties it. A turn that ends in an error empties it too. The turn end Grok Build reports as the session shuts
  down changes nothing.
- When a background shell command or subagent finishes, Grok Build wakes the session for a turn of its own, started by
  a **completion notice**, and the session reads as *working* for that turn as for any other. A completion notice is a
  prompt wrapped in `<system-reminder>`: `Background task "<id>" completed (…)` for a shell command, and `While you were
  idle, N background subagent(s) completed:` followed by a `=== Task <id> ===` block for each subagent. The work it
  names leaves the list at once, and that turn's end lists what is left. It counts as a prompt Grok Build sent itself,
  not one sent from its input box.
- A subagent's own starts and stops are not read: between the session's turns the list changes only by a completion
  notice.
- A turn whose end lists work still running is held on that work, not over. Grok Build's turn-end backstop (see its
  attribution under "What the statuses are derived from" in `docs/product/session-statuses.md`) is ignored while the session is at its prompt with work
  listed, so it does not end that turn either. Once the session is *working* again, on a completion notice or any other
  prompt, a turn that reports no end of its own is ended by the backstop as any other is.

## The list across restarts and the end of the process

On either agent:

- The list survives Octoboard's own restart, planned or after a crash, while the session's process keeps running in
  its process holder: it is written to disk whenever it changes (see `~/.octoboard/background-tasks.json` under
  `docs/product/files-octoboard-owns.md`), and a session Octoboard takes over again after the restart gets it back when
  the process taken over is the one that left that work, so it keeps reading as *working in background* until its
  agent reports again. What the agent reported while Octoboard was down is applied on top of it. A Claude Code subagent
  stop still waiting out the 2 seconds above when Octoboard went down counts as having emptied the list.
- When the process taken over is another one than the process that left the saved list, the saved list is dropped,
  together with the subagent starts, stops and finished-work notices reported on top of it, which say nothing of what
  the earlier process left; a turn end reported meanwhile, which lists everything still running, stands. A session kept
  claimed for a process holder that cannot be connected to yet (see "A holder that cannot be connected to" in
  `docs/product/process-holders.md`) shows no list until that holder's terminal is taken over, and then gets the list
  back on the same terms; the saved list of a session whose process is not taken over at all is dropped.
- The list goes when the session's process ends — archived, interrupted, switched to another account, restarted for a
  change of model or switches, or handed off. The launch's background work is stopped except for processes the user
  kept, under "Automatic stopping and its boundaries" in `docs/product/background-processes.md`. A session resumed or
  restarted on its conversation starts with no list: Claude Code does not start stopped background agents again when it
  resumes a conversation, and work the agent itself starts again in the new process is listed by that turn's end.
- It is given only while the session is at its prompt: in any other status the session shows that status and no list,
  and what was last listed shows again if it comes back to its prompt without a new turn end.

## Standing background tasks

**A background task can be standing: it runs on, but nobody waits for it to end.** It stays listed, marked
`standing: true`. There are two kinds:

- **A passive watcher**: a monitor Claude Code arms by itself, such as the live updates of an artifact it published. It
  is recognised from Claude Code's own list: a task of type `monitor` with no command, MCP server or tool. It stands from
  the turn end that lists it. A monitor the agent starts with a command is a wait it asked for, and does not stand
  from the start.
- **A service**: a task with a `command` that **4** looks in a row, about **6 seconds**, have found running a service
  in the same shape. The daemon looks every **2 seconds**, only while some session lists a task with a command: at the
  agent's direct child processes whose command line carries the task's command (the shell Claude Code runs it in) and
  at what descends from them, so a server that begins listening some time after its turn ended is found too.
  - A look finds the task running a service only when some of its processes listen on a TCP port and every other
    process of it is an ancestor of a listener (the shell, a script runner waiting on it) or a descendant of one (a
    helper it started). Any other process is work still going on, and the task then runs no service: a test run whose
    servers listen while its other steps go on does not stand, nor does a dev server with a process beside it that does
    not listen (such as `concurrently "vite" "tsc -w"`).
  - The shape is the listening ports held and the set of the task's processes. A process started or ended changes it,
    and so does a process ID reused by a new process. A server whose processes keep starting or ending therefore never
    stands.
  - A look that finds the task in another shape counts it from one again, and a standing task stops standing at once. A
    look that does not find it running a service stops it standing, and the count starts again from none.

  A later list from the agent, which says nothing of ports, leaves a task found standing standing. The list is saved
  with its standing across Octoboard's restart (see "The list across restarts and the end of the process" above): a task
  restored as standing stays standing at the next daemon's first look if that look finds it running a service, and the
  same-shape rule applies from the look after.

Only Claude Code gives what this needs, the task's command and how its processes are found among the agent's. The tasks
of every other agent never stand.

**What a standing task does not count for.** Only a task that does not stand is work the session is held on:

- **The status shown.** A session at its prompt whose listed tasks all stand shows the status it would show without
  them — *paused*, *done*, *awaiting instructions* or *child sessions working* — not *working in background*, and lists
  ranked by status place it so. Such a session does not make the session it is bound to read as *child sessions
  working* either (see "Done, awaiting instructions and child sessions working" in `docs/product/session-statuses.md`).
- **Prevent sleep** (see "When the computer is kept awake" in `docs/product/keeping-the-computer-awake.md`).
- **`idle_after_report`** (see "Session records" in `docs/product/what-every-session-reads.md`).
- **A Claude Code turn's end.** A turn end whose remaining tasks are all passive watchers ends the turn like one that
  lists none, and the turn is reported to its owner as usual (see "When a session does not report" in
  `docs/product/reporting-to-owners.md`). A turn held on any other task stays held, a server later found standing
  included: neither the daemon's looks nor Claude Code's later notification that it is idle end it.

**What still counts every task, a standing one included.** These end the agent's process, and a server with it:

- quitting the application and `octoboardd stop` ask for confirmation (see "Quitting" in
  `docs/product/application-lifecycle.md`);
- archiving asks for confirmation, which says the session's background work stops (see "Archiving, interruption and
  resuming" in `docs/product/archiving-and-resuming-sessions.md`);
- opening the session in its agent's application stays blocked, with a reason of its own while only standing tasks
  hold it (see "When it can be used" in `docs/product/opening-a-session-in-its-agents-app.md`);
- a change of the session's account's sharing counts the session as working (see "When a change is carried out" in
  `docs/product/sharing-the-default-configuration.md`);
- a handoff warns that the session's background tasks may stop and lists them in its package (see "Handing off from
  the window" and "The handoff package" in `docs/product/handing-off-sessions.md`);
- the daemon's refusals for a session at work, such as `session_working`.
