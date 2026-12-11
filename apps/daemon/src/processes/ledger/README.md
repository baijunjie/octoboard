# Agent-launch process ledger

`apps/daemon/src/processes/ledger/` owns attribution, persistence and cleanup of the processes an agent launch starts,
including descendants that leave the agent's terminal session. It reads the system's process table through
`apps/daemon/src/platform/proc_table/` (the macOS, Linux and Windows readers, shared with the project shell terminals'
busy check) and builds process trees for the request layer in `apps/daemon/src/coordinator/processes.rs`; the wire
interface belongs to [`apps/daemon/PROTOCOL.md`](../../../PROTOCOL.md).

The ledger is held on `AppState`. Launch setup enters through `apps/daemon/src/coordinator/launch.rs`; the carry-over of
a restart (an account switch, a model change, a change of an account's sharing) is driven by
`apps/daemon/src/coordinator/restart.rs`, which the account switch, model change and
`apps/daemon/src/coordinator/account_sharing.rs` run through; the handoff's carry-over goes through
`apps/daemon/src/coordinator/handoff.rs`, environment tagging through `apps/daemon/src/session/term/mod.rs`,
process-end cleanup and shutdown through `apps/daemon/src/coordinator/exit_watch.rs` and
`apps/daemon/src/state/process_exit.rs`, startup reconciliation through `apps/daemon/src/main.rs`, and the owner's moves
of trees through `apps/daemon/src/mcp/tools/transfer/processes.rs`.

The holder processes (`apps/daemon/src/holder/`, [README](../../holder/README.md)) are the daemon's own to the ledger: the scanner lists them from the
registry files in the `holders` directory of the data directory the ledger is built with (`paths::holders_dir_in`;
`registry::list`, the running ones, matched by their start time) and gives them to the table (`Table::with_holders`).
`Table::protected` then covers a holder process and its direct children (the agents and shell terminals it starts, and the companion an agent's terminal runs with) and
the terminal sessions those children lead, exactly as it covers the daemon's own direct children, so rule 1 of
`attribute.rs` never attributes them, `trees_of_project` never lists them as left behind or kept, and a shell terminal's
processes under a removed directory are not shown as left behind. Before forgetting a gone holder's records at
startup, `apps/daemon/src/coordinator/unlinked.rs` gives each recorded launch's containment to the previous run's
leftovers through `containment_orphaned`. This reopens it even when no attributed task was persisted, so a companion
left by an older holder can still be found through the launch's Windows job. Reconciliation reads the previous ledger
before stopping those members: explicit keeps are preserved, and when the file is unreadable, all members whose keep
decisions are unknown are preserved for the next daemon too.

Where things are: `mod.rs` the types, the launch lifecycle, reconciliation and `ForgetLaunch`, `attribute.rs` the rules
that attribute processes to launches, `scan.rs` the scan of the table, the scanner thread and the stop of what ended
launches left and what has worked in a removed directory, `keepable.rs` why a tree cannot be kept (`Unkeepable`, the agent-console rule and the agent-command-group rule),
`listening.rs` which of an agent's background tasks run only a service (a process listening on a port, with nothing else of the task's tree but what waits on it or serves it) and the shape each is seen in (`ServiceShape`),
`looks.rs` the deadline-bounded looks at working directories
and project directories, `trees.rs` listings and stop, keep and move by tree, `carry.rs` carry-over between launches,
`persist.rs` what is kept on disk (`Persisted::from_book`, `read_back`), `stop.rs` stopping by identity and the rounds of
signals that follow what started meanwhile, and `table.rs` the table as the ledger reads it, over
`platform::proc_table`.

## External interfaces

- `ProcessLedger::new`, `ProcessLedger::start` — construct the ledger for a daemon's data directory and start its
  process-table scanner and reconciliation.
- `forget_inherited_tag` — remove a parent launch's tag from the daemon's own environment at startup.
- `ProcessLedger::begin_launch`, `PendingLaunch`, `ProcessTag`, `TAG_VARIABLE` — reserve and carry the attribution tag
  and the `platform::proc::Containment` used when launching an agent. Where the containment lists its members, the
  ledger attributes them to the launch; otherwise it finds them by the tag in their environment.
- `ProcessLedger::launch_started` — associate a reserved launch with its running agent process (a `platform::proc::ChildHandle`).
- `ProcessLedger::containment_adopted` — for an agent a starting daemon adopts from a holder: take into its launch the
  containment the host still keeps for it (where the host lists a containment's members), before `launch_started`
  follows the launch and before the reconcile. The reconcile then reads back what the previous run's file recorded for
  such a launch as the launch's own: its attributed processes (`Persisted::attributed`) and its terminal sessions
  (`Persisted::launch_sessions`, which `Persisted::from_book` writes for every launch but an ended one) go back to the
  launch the book follows instead of to an ended launch, and `reopen_containments` skips the launches the book follows,
  so a launch's job members are never taken for an ended launch's.
- `ProcessLedger::containment_orphaned` — give startup reconciliation the containment of a launch whose holder is
  known gone, including a launch no attributed task in the ledger file names.
- `ProcessLedger::launch_unlinked` — for an agent a holder the starting daemon cannot link to yet runs: follow its
  launch, with the containment the host still keeps for it, before the reconcile, so that what the previous run's file
  attributed to it stays the launch's and nothing of it is stopped as an ended launch's. Once the holder is linked to
  and the agent adopted, `launch_started` follows it on; once the holder is known to be gone, `end_launch` ends it.
- `ProcessLedger::hold_previous_run`, `ProcessLedger::release_previous_run` — while such a holder may run a session no
  record places, whose launch would read as ended: the reconcile still reads the previous run's file back and the
  ledger follows, scans, ends and writes down this run's launches as ever, but what the reconcile finds left by the
  previous run, and what descends from it, is kept rather than stopped, by the reconcile and by every scan, until
  `release_previous_run` once no such holder is left; the next scan stops it then. A launch followed meanwhile
  (`launch_started` or `containment_adopted` for an agent adopted from a holder linked to late) takes back what the
  previous run's file recorded for it, processes and terminal sessions, which the read-back had given an ended launch;
  at the release, what a launch followed then was recorded for goes to it too, and so does what descends from what was
  taken back.
- `ProcessLedger::await_reconcile` — called by the daemon before adoption: until the reconcile has read the previous
  run's file back, the scanner stops nothing and nothing is written, so a launch followed during adoption (which starts
  the scanner thread) can neither stop what the file says was kept nor overwrite the file. A launch that ends in that
  time (`end_launch`, such as an adopted agent found exited) is marked ending and its carry-over or stop is queued; the
  reconcile runs the queue once it has read the file.
- `ProcessLedger::scan_before_ending`, `ProcessLedger::end_launch` — observe and clean up the processes of a launch
  being ended. On Linux, where the launch has a cgroup v2 group, the end then kills what is still in its group and
  in the groups of the launches carried over to it, and removes them; kept processes and those moved to another
  launch are moved out first (into that launch's group, or into the cgroup the ended launch's group is in), as
  `keep_trees` and `move_trees` already move them when they are kept or moved. The reconcile takes in the groups an
  earlier run left (`Containment::leftovers`) as it does the launches its file names, and an empty one is removed.
- `carry.rs`: `ProcessLedger::mark_carry_over`, `ProcessLedger::withdraw_carry_over`, `ProcessLedger::hold_for_launch`,
  `HeldForLaunch` — carry a launch's processes over to another session's launch when it ends, instead of stopping them
  (a handoff, an account switch, a change of a session's model, a change of an account's sharing), holding them while
  the receiving session has no launch running.
- `carry.rs`: `ProcessLedger::close`, `ProcessLedger::end_held_launches` — carry nothing over once the daemon is
  shutting down, and stop what was held.
- `ProcessLedger::move_trees`, `MoveRefused` — move chosen trees of one session's running launch to another's (the
  `transfer_processes` tool).
- `ProcessLedger::reconcile` — reconcile persisted attribution with the running process table.
- `ProcessLedger::trees_of_sessions`, `ProcessLedger::trees_of_project` — produce the process-tree
  listings consumed by session and project requests.
- `ProcessLedger::tasks_listening`, `ServiceShape`, `ServiceTasks` — for each launch given, with the marker each of its
  background tasks' processes carry in their command line (from the provider), which tasks run only a service, by task
  id, each with its `ServiceShape` (the ports its listeners hold and every process of its tree by pid and start time).
  A task's processes are a direct child of the launch's agent whose command line holds the marker, and what descends
  from it; the task is included when some of them listen on a TCP port and every other one is an ancestor of a
  listener (a wrapper shell, a script runner) or a descendant of one (a helper), so a task with other work going on
  beside its servers is left out. Every launch is answered from one read of the table and one of the processes' sockets,
  and a launch whose answer cannot be told is left out. The session state's periodic look at
  `BackgroundTask::standing` (`apps/daemon/src/state/background.rs`) calls it every `SCAN_INTERVAL` and makes a task
  stand only once consecutive looks have seen the same shape.
- `ProcessLedger::trees_still_running` — which of the trees a session's earlier listing named still run, for what a
  restart ended.
- `ProcessLedger::trees_counted` — count the trees of every project and console session, without
  describing them, for the request layer's global count.
- `ProcessLedger::listed_lately`, `ProcessLedger::note_listed` — share recent listings between client requests; a
  listing is noted only with the generation read before it.
- `ProcessLedger::counted_lately`, `ProcessLedger::note_counted`, `ProcessLedger::claim_counting`,
  `ProcessLedger::lists_generation` — share the global count between client requests: the last counts, the claim that
  makes overlapping requests wait for one computation, and the generation that keeps a read made before a stop, a keep
  or the end of a launch from being noted after it.
- `ProcessLedger::stop_trees`, `ProcessLedger::keep_trees` — apply the user's process-tree choices; a kept tree is
  recorded with the project it is listed under, and `trees_of_project` lists it among the project processes, the trees
  of the project no session owns (kept, and left behind). `stop_trees` answers `TreesStopped`: the trees it stopped,
  and the processes still running once it is through (the system refused to kill them, or they outlived the kill),
  each with the tree it was stopped with and why; `stop.rs` traces a process a round's scan finds back to the target of
  the first round it descends from, so a follow-up is told against the tree that was named. `keep_trees` refuses, with nothing kept, a request naming a
  tree with a process that ends with its launch whatever keeps it (`Unkeepable`, with its `reason`: attached to its
  agent's own console, or in the process group of one of its agent's running commands), and the listings mark such a
  tree as not keepable with that reason.
- `ProcessLedger::command_groups_end` — record, for a launch whose provider declares
  `Capabilities::ends_command_groups_on_exit`, that its agent ends the process groups of its running commands on exit,
  with the launch's command host (`MessageTransport::command_host`) where the agent runs its commands through a server of
  its own; `apps/daemon/src/state/live.rs` calls it once the launch is followed.
- `ProcessLedger::agent_helpers` — record, for a launch, the markers its provider declares
  (`Capabilities::helper_process_markers`) for the agent's own helper processes, which end with the agent by
  themselves (Claude Code's git monitor wrapper); `apps/daemon/src/state/live.rs` calls it once the launch is followed.
  The scanner reads the command line of each direct child of such an agent once (a child younger than `SETTLED` that
  is no helper is read again, since it may still show its parent's arguments; a settled one whose line cannot be read
  counts as no helper), outside the book's lock. A child carrying a marker, what descends from it and the terminal session it leads are internals as the agent's own session
  is: rule 1 of `attribute.rs` attributes them to no launch, releases them when an earlier scan or run attributed them,
  so they are never listed, counted, kept or stopped (`Book::refresh_helpers` finds them).
- `ProcessLedger::project_processes`, `ProcessLedger::stop_project_processes` — list and stop a project's processes,
  for its removal.
- `carry.rs`: `HeldForLaunch::keep_what_is_held` — keep what a failed restart (an account switch, a model change, a
  change of an account's sharing) still holds for the session, under its project.

## Known limits

- The agent-command-group rule (`keepable.rs`) reads each process's process group from the table (`ProcInfo::pgid`),
  so it applies only where the host has process groups; on Windows there is none and only the console rule applies. A
  tree is refused only for a process in a group led by a process that still runs and descends from the runner of the
  agent's commands (the agent, or its command host) with no other group leader between: a process that started a group
  of its own (`setsid`, `setpgid`), or whose group's leader has exited, is not refused, and neither is one of a launch
  whose runner has exited.

- On Linux a launch's process enters the launch's cgroup v2 group before its program runs (a hook in the child,
  `Containment::enter_before_exec`), so nothing it forks starts outside the group. Only where that entry fails is the
  process moved in just after it starts (`ChildHandle::started`), with what it has started by then: a process it forked
  and that left it before that move is outside the group, and found by the other rules alone. Without a writable cgroup v2
  subtree (no `Delegate=yes`, a read-only hierarchy), launches have no group, which is logged once, and are followed
  as on macOS. A launch a holder starts has its group made below the cgroup of the holder that issues the launch's key
  (`Containment::for_held_launch`, settled by `Containment::place_with_host` once that holder is known), which the holder
  joins (`Containment::join_launch`): for a holder detached from the daemon that is the daemon's cgroup, for a holder run
  as a systemd user unit its own delegated cgroup, which outlives the daemon. The daemon notes each holder's cgroup
  (`Containment::note_host`) when it lists the holders at start and whenever it links to one, and `reopen` and
  `leftovers` (hence `containment_adopted` and the reconcile) look below its own cgroup and the noted ones. A holder that
  dies while no daemon runs is not noted by the next one, so the groups left below its cgroup are not found: its crash
  table ends its programs, and the ledger file and the launches' tags still follow any process that escaped. A group is never ended while a process to be spared cannot be moved out of it; it is then left to the
  ledger's own stops, and removed once empty.
- The looks at a working directory or a project directory run as a pass bounded by a deadline (`looks.rs`), and one that
  outruns it is skipped while it is stuck. Only a directory whose kernel-reported text may lie under a project root is
  looked at; on macOS the report of the working directory is itself read in such a bounded pass, since it may stat the
  vnode.
- A process whose environment cannot be read (an Apple platform binary on macOS with SIP on, such as `/bin/sleep`)
  that a shell left running in the background is never attributed when that shell exits within one scan interval: its
  chain no longer reaches the launch, the shell's terminal session was never recorded, and it has no readable tag. It is
  neither listed nor stopped with the launch.
- A helper of a kept process that both double-forks and starts a terminal session of its own between two scans escapes
  the kept tree, and is stopped with the launch whose tag it carries.
- On Windows no process's environment is read, so no process is attributed by its tag: a launch's processes are found
  by their parent chain (rule 3 of `attribute.rs`) and by membership of the launch's job (rule 5). A child of a kept process
  whose parent exits within one scan interval loses the chain to the kept process, and the job it is still a member of
  pulls it back to the launch, so it is stopped with the launch instead of being kept.
- On Windows a process has no terminal session, so the rule that leaves out what sits in an agent's own session (rule 1)
  finds nothing: the agent's own internals (its MCP servers and other helpers it starts as children) reach the agent by
  their chain and are listed among the launch's process trees, where the user can see and stop them, and keep those
  not on the agent's own console (next item). Accepted as it is.
- On Windows the agent runs on a pseudoconsole, and ending its launch closes it, which ends every process attached to
  that console whatever keeps it. So a tree with a process attached to the agent's own console
  (`platform::proc::shares_console`, compared with the launch's `agent`) is listed as not keepable
  (`unkeepable_reason` `agent_console`), and a keep naming it is refused; a process whose console cannot be told is
  taken not to share it. Only what the user starts on a console of its own can be kept from a launch there.
- On Windows a Store `pwsh` that an agent's own tool starts (an app-execution alias, which the agent, not the daemon,
  starts) leaves the launch's job with everything it runs: such a process gets a job of its own on start. Its tree is
  attributed to the launch only through its parent chain (rule 3 of `attribute.rs`), once a scan has seen the chain
  reach the agent; attribution then sticks after the chain breaks. An attributed tree is stopped with the launch
  (`ProcessLedger::end_launch` stops everything attributed, not only the job's members) and, after a daemon crash, by
  the next start's `ProcessLedger::reconcile`, which stops the attributed processes the saved records name. Only the
  in-process crash kill (`platform::proc::crash`) is limited to the agent itself and the job's members on the agent's
  console, so it does not reach such a tree. A tree whose chain to the agent broke before any scan saw it belongs to no
  launch: it is neither listed nor stopped. Accepted as it is: which PowerShell runs a tool call is the agent's choice.
