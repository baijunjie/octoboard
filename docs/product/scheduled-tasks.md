# Scheduled tasks

A **scheduled task** has Octoboard start a session at a set time, once or on a repeating schedule, handing it a prompt
to work on; a task can run a script first and start the session only when the script's result calls for it. The daemon
owns the tasks: it stores them, works out when each next runs, starts the session when one comes due, and keeps a
record of each task's recent runs. Every window of a daemon lists and edits that daemon's tasks on its Scheduled tasks
page (see `docs/product/scheduled-tasks-page.md`), and hub sessions and project coordinators read and, with the
user's approval, change them through Octoboard's tools (see "The scheduled task tools" below); the wire contract is
"Scheduled tasks" in `apps/daemon/PROTOCOL.md`.

## What a task holds

- **What it starts**: a hub session in a workspace, or a project session in a project of that workspace.
- **The launch settings**, those of the session dialog (see "The session dialog" in `docs/product/opening-sessions.md`):
  the session's name, agent, account, model, reasoning effort and compatibility switches. A setting the task leaves
  open is decided at each run as it is for a session opened with defaults: no name gives the session its default name,
  and an agent, account, model or effort the task does not name comes from the project, else the workspace, at the time
  of the run (see "Which agent a session uses", "Which account a session uses" and "Which model and reasoning effort a
  session uses" in `docs/product/opening-sessions.md`). A task that names neither an agent nor an account has its
  **agent** on **Automatic**: each run can also move on to another added agent. A task that names an agent and no
  account has its **account** on **Automatic**: each run takes a usable account of that agent (see "The agent and
  account of a run" below).
- **Report to**, for a project task only: by default, each session the task starts reports directly to the user. Choosing
  a hub session of the task's workspace directs reports to that session (see "Coordinators with a parent session" in
  `docs/product/hub-orchestration.md`).
- **The prompt**: what each session it starts is handed as its opening task, so the session comes up working on it.
  It is required, except for a task whose script step never starts a session (see "The script step" below).
- **The script step**, optional: a script each run executes before deciding whether to start the session (see "The
  script step" below). A task without one starts its session at once.
- **The schedule** (below).
- **Catch up missed runs**, the task's catch-up window: how old an occurrence the task missed may be and still be made
  up by one run — **Off**, 1 hour, 6 hours, 12 hours, 24 hours, 3 days or 7 days (see "Running a task" below). It is
  Off unless the task is created or changed with a window, and tasks saved by a version without the setting have it
  Off.
- **Whether it is enabled**. A new task is enabled unless it is created turned off.
- **Whether it archives the sessions it starts automatically**, off unless it is created or changed to do so (see
  "Archiving the sessions a run starts" below). The switch describes when archiving happens. In either state, the
  help tip beside its label explains pauses for a response, abnormal endings and sessions that report to another session.

A task is called by its name, else by the first line of its prompt, else — a task whose prompt is blank — by its script:
the first line of its script text that is not blank, or the last part of its file's path, split as the daemon host
writes paths (a Windows host's at `\` or `/`, any other's at `/`). The Scheduled tasks page, the notification of a
run's outcome and the confirmation of a task change all name it so.

## Schedules

| Schedule | Runs |
|---|---|
| Once | at one date and time |
| Every hour | every hour at a chosen minute past it (0 to 59), in every real hour across a daylight saving change |
| Every day | every day at a chosen time |
| Weekdays | Monday to Friday at a chosen time |
| Every week | on each of the chosen days of the week (at least one) at a chosen time |
| Every month | on one day of the month (1 to 31) at a chosen time; a month without that day runs on its last day, so day 31 is the last day of every month |
| Every year | on one day of one month at a chosen time; a day the month never has (30 February, 31 April) is refused, and 29 February runs on 28 February in a year without it |
| Manual only | never on its own, only by Run now |

There are no cron expressions.

**Schedules are read in the local time zone of the machine the daemon runs on**, not the window's: a remote daemon's
tasks run by that machine's clock. The page shows and enters times in that zone and names it where the window's own
zone differs (see "What the page shows" in `docs/product/scheduled-tasks-page.md`). A wall-clock time a
daylight saving change skips runs as far past the change as it was past the hour before it (02:30 on a night that jumps
from 02:00 to 03:00 runs at 03:30); one the change repeats runs at its first occurrence.

**Known limit**: when the machine's time zone changes, the next run already worked out for each task is not worked out
again, so the first run after the change comes at the old zone's time; runs after it follow the new zone.

## Running a task

**A run starts the task's session as the session dialog would open it**, in the task's workspace or project with its
launch settings, and goes through the same launch rules, refusals and failures (see `docs/product/opening-sessions.md`).
The session is the user's own, as one the user opens is. A run's refusal or launch failure is recorded on the task as a
failed run (below) and is never an error alert in a window. A task with a script step executes its script first, on
every kind of run, and starts the session only when the script's condition holds (see "The script step" below).

- **Due runs.** The daemon starts each enabled task's session when it comes due, and works out the task's next run at
  once; a one-off has none after it has run.
- **Missed runs.** The occurrence a task is waiting for runs on schedule when the running daemon reaches it at most
  two minutes late, whatever the task's catch-up window; one that comes due while a starting daemon still holds its
  tasks back (below) counts as reached on time too. Every other occurrence that passed without running is
  missed: one that came due while the daemon was not running (looked at when the daemon starts), one the running daemon
  reaches more than two minutes late, as after the machine slept, and one whose run the daemon's own stop refused. Of a
  task's missed occurrences, the most recent runs once, as a catch-up, if it is no older than the task's **Catch up
  missed runs** window, and nothing runs for them otherwise; with the window Off, nothing is ever made up. Several
  missed occurrences never make more than one catch-up run, and either way the task's next run moves on past them. The
  window is read each time the daemon looks at the task, so a change applies to the next missed occurrence it finds. A
  scheduled or catch-up run that the daemon's own stop refuses, or ends while its script is executing, is not recorded,
  and the next daemon makes it up only within the window.
- **When the daemon starts**, no due or missed run starts until the daemon knows which agents are installed and has read
  every account once, or one minute has passed, so that a run does not pick an account that turns out to be used up or
  logged out.
- **Run now** runs a task once at once, whatever its schedule and whether it is enabled, and leaves its schedule as it
  is. A session's `run_scheduled_task` is a Run now too (see "Changing tasks from a session" below).
- **A disabled task** does not run on its schedule and is not caught up; it has no next run. Turning it on works out
  its next run from that moment, so occurrences passed while it was off are not run.
- **A one-off that has run** stays listed, with no next run, until it is deleted; it can still be run with Run now, and
  edited.
- **Overlapping runs are not skipped**: a run that comes due while the session an earlier run started is still at work,
  or while an earlier run's script is still executing, runs as well.
- **A task stored with a prompt that saving now refuses** — nothing but whitespace once its control and invisible
  characters are ignored, saved before that was checked — starts no session: the run fails for the missing prompt, as
  saving such a prompt is refused (see "Saving a task" below).
- If the chosen **Report to** session is archived, deleted or still starting, the run starts an independent session
  that reports directly to the user. The run record notes that it started independently.
- **While the daemon is stopping**, nothing is started (see "Quitting" in `docs/product/application-lifecycle.md`): a
  Run now asked for then is refused, and one the stop overtakes once it was accepted — its script ended by the stop
  included — is recorded as a failed run.

## The agent and account of a run

A run settles its agent and account as a new session does (see "Which agent a session uses" and "Which account a session
uses" in `docs/product/opening-sessions.md`), with two differences: a task whose agent is on Automatic can move to
another agent, and an account that has used up its quota is never run on, since the session would only stop on its usage
limit. An account not logged in is not run on either, unlike for a session the user opens from the session dialog, since
nobody is at its conversation view to log in.

- **Agent on Automatic** — the task names neither an agent nor an account: each run starts from the project's default
  agent, else the workspace's, and takes a usable account of it. When none of that agent's accounts can be used, or the
  agent is not installed or not added, the run goes on to the other added, installed agents in added-agent order, taking
  a usable account of the first that has one. The next run starts from the default agent again.
- **Account on Automatic** — the task names an agent and no account: every run keeps to that agent. It starts from the
  project's account for the agent, else the workspace's, or, while **Automatically select an account** is on, from the one
  whose weekly quota resets soonest; when that one cannot be used, it takes another account of the same agent. The next
  run starts over in the same way. When none of the agent's accounts can be used, the run fails; it never goes on to
  another agent.
- **With an account named**, the agent's default account included, every run keeps to it. Where the task names no agent,
  the agent is the account's; for the default account, which every agent has, it is the project's default agent, else
  the workspace's. When the account cannot be used, the run fails with the account's refusal (`account_disabled`,
  `account_quota_exhausted`, `account_not_signed_in` or `account_sharing_in_progress`), and no other account is tried.

**Automatically select an account** decides only which account of an agent comes first, not whether another account or
agent is tried.

**The model, reasoning effort and compatibility switches of a task whose agent is on Automatic** are those the project
or workspace sets for the agent the run picks. Where such a task holds any of its own, as one a session's tool made can,
they apply only on the agent the run starts from: on another agent the session takes what it inherits for that one. A
task that names an agent, whether or not its account is on Automatic, can hold its own, which are that agent's and apply
on whichever of its accounts the run takes.

**When no account can be used, the run fails with one reason** (`no_usable_account`) that lists, agent by agent in the
order they were tried, each account passed over, in the saved display order, and why: turned off, not logged in, used
up, or its sharing being changed. With the agent on Automatic, an added agent that is not installed is listed too, as
not installed. Where all there was to try is one account of the agent the run starts from, the run fails with that
account's own refusal instead.

## The script step

**A task's script step is a script each run executes before it decides whether to start the session.** It holds what
runs, the condition under which the session is started, and a timeout. Scheduled runs, catch-ups and Run now all go
through it alike.

**What runs** is one of:

- **Script text**, run on macOS and Linux by the user's login shell program — the one `$SHELL` names, else the one the
  user database names, else `/bin/sh` — as `-c <text>`; on Windows by PowerShell found on the daemon's `PATH` (`pwsh`,
  else Windows PowerShell) as `-NoProfile -Command <text>`, and where neither is found, by Git for Windows' `bash -c`,
  else `cmd /d /s /c`.
- **An executable file with arguments**, started directly with those arguments and no shell in between. Its path is
  taken as follows: one starting with `~/` (or `~\` on Windows) is in the home directory of the user the daemon runs
  as; another relative path with a folder part (`./check.sh`, `bin/check`) is taken from the task's working directory
  (below); an absolute path as it is; and a bare name (`make`) is looked up on the script environment's `PATH`, as a
  shell would. A file that cannot be started that way — missing, not executable, or on Windows a `.ps1` or another file
  that is not itself a program — cannot start (below).

**The condition** decides, from how the script ended, whether the session is started:

| Condition | The session is started when |
|---|---|
| `always` | the script ended, whatever its result |
| `exit_code_zero` | the script exited with code 0 |
| `exit_code_nonzero` | the script exited with any other code, or a signal ended it |
| `stdout_not_empty` | the script wrote something other than whitespace to its standard output at any point, a part since cut from the kept end included |
| `never` | never: the run only executes the script, and the task's prompt may be blank |

**The timeout** is 1 to 86,400 seconds (one day). The agents' tools take 600 seconds (ten minutes) when a call leaves it
out.

**Where and how the script runs:**

- in the project's directory for a project task, and in the workspace's working directory for a workspace task; a directory
  that is not there means the script cannot start;
- with the environment agents are launched with, the fallback environment included where the login shell's cannot be
  read (see "The launch environment" in `docs/product/launching-agents.md`), plus `OCTOBOARD_TASK_ID`, the task's id;
  `OCTOBOARD_RUN_ID`, the id the run is recorded under; `OCTOBOARD_TRIGGER`, `scheduled`, `catch_up` or `run_now`; and,
  for a project task only, `OCTOBOARD_PROJECT_DIR`, the project's directory;
- with no standard input.

**A script still running when its timeout passes, or when the daemon stops, is ended with everything it started**: on
macOS and Linux everything in its process group is sent `SIGTERM`, and whatever is still there 2 seconds later is
killed. A process the script left behind that still holds its output open after the script exited is killed too.
On a planned restart or a shutdown, including one by signal, the daemon waits up to **5 seconds** for running
scripts to end and their runs to be accounted for. If a launch or a disk write stalls, the daemon can exit before
that work finishes. A script still waiting for its environment never starts. The rules in "Running a task" above
apply even if the stop comes during preparation.

**The last 16 KB of the script's standard output and of its standard error are kept**, as text, each with whether
earlier output was cut; bytes that are not text are replaced.

What comes of the run (see "Run records" below):

- **The condition holds**: the task is read again, since it may have changed while the script ran. A task deleted
  meanwhile starts no session and records no run. Otherwise the session is started from the task as it is now — its
  target, launch settings, Report to and prompt, as edited meanwhile — as a task without a script starts it; only
  whether it archives the session automatically stays as it was when the run began (see "Archiving the sessions a run
  starts" below). The session is handed the prompt followed by a block giving the script's result: a line opening the
  block, then the exit code (or that a signal ended the script), then the standard output and the standard error, each
  `(empty)` when there is none and noting where earlier output was cut. For example:

  ```text
  Check last night's failed builds and summarize what broke.

  --- Result of the script this task ran before starting this session ---
  Exit code: 1
  Standard output:
  2 builds failed: api, web
  Standard error:
  (empty)
  ```

  The block carries all of the output the run's record keeps, up to 16 KB of each (see "Run records" below), nothing
  of it cut again. A first task that long may not fit an agent's command line beside what else the launch passes there
  (its role text, above all on Windows); the session is then given it as its first message instead (see "The first
  task" in `docs/product/launching-agents.md`).

  A refusal or launch failure after the script ran its course fails the run as it would without a script.
- **The script ended and the condition does not hold**: no session is started, and the run is recorded as
  **condition not met**, which is not a failure.
- **The script ran past its timeout**: it is ended as above, no session is started, and the run fails with
  `script_timed_out`, worded that the script did not finish within its timeout, named in the largest unit that holds it
  in whole numbers ("10 minutes"), and so was stopped and started no session, with the remedy to shorten the script or
  raise its timeout.
- **The script could not start**: no session is started, and the run fails with `script_could_not_start`, worded that
  the script could not be started and so started no session, with the remedy to check that its file exists and can run
  and that the task's working folder is still there.

**While a run's script executes, its task counts as running** (see "Run records" below): every window is told when a
script starts and again when it ends.

## Archiving the sessions a run starts

**A task with automatic archiving on archives the session each run starts once that session's first turn ends** — the
turn working on the prompt the run handed it — while the session is at its prompt. Whether the task archives
automatically is read when the run begins — before its script, for a task with one — so changing it later, even while
the script runs, does not change what happens to the session that run starts.
The archive is an ordinary one, as the user's archive from the session's row makes it, but with nothing asked: the
session's background processes are stopped, except those marked Keep (see `docs/product/background-processes.md`), and
the branches and worktrees bound to it are removed only as far as that needs no force (see "Which archives and
deletions remove them" in `docs/product/branch-and-worktree-cleanup.md`).

- **Waiting on the user does not end the turn.** A first turn that stops on a permission prompt or a question goes on
  once it is answered, and the session is archived when that turn finally ends at the prompt.
- **A first turn that ends abnormally is not archived**: one that is cancelled, fails, is declined, or stops on the
  account's usage limit — the session shown paused (see "Paused" in `docs/product/session-statuses.md`) — or that ends
  with a usage-limit dialog up. The session is left for the user, and no later turn archives it: the first turn's end
  settles it either way.
- **A first turn that ends with questions waiting for the user's answers** (see `docs/product/questions-card.md`) is
  not archived either, which would withdraw them; as above, no later turn archives the session.
- **A session that reports to a hub session** — a project task's Report to, where that session took it — is not
  archived by this; it archives itself when it reports done with nothing left open, as any coordinator with a parent
  does (see "Automatic archiving" in `docs/product/reporting-to-owners.md`). A session started independent because its
  Report to session could not take it is archived as any other.
- **An archive that is refused is not tried again**: where the session or a session under it is locked (see "Locking a
  session" in `docs/product/sessions.md`), or a session under it is not archived, the session stays as it is.
- **The intention lives only in the running daemon.** A session whose first turn has not ended when the daemon
  restarts, or that is resumed or switched to another account before then, is never archived automatically. A session
  archived, interrupted or deleted before its first turn ends is left as it is.

Nothing is reported when a session is archived this way, or left unarchived: the session moves to the archive as any
archived session does (see `docs/product/archive-view.md`).

## Run records

Each run is recorded with when it ran (when it ended: for a task with a script step, after the script), what started it
— its **schedule**, a **catch-up** or **Run now** — and what came of it:

- **started**, with the session it started (which may since have been archived or deleted), and whether it started
  independent because its Report to session could not take it;
- **condition not met**, for a run whose script ended with its condition not holding, so that no session was started;
  this is not a failure;
- **failed**, with the reason, as an error alert would word the same refusal or failure.

For a task with a script step, each outcome also carries what the script came to — how it ended (its exit code, or a
signal; past its timeout; or unable to start, with why), the kept ends of its standard output and standard error, and
whether its condition held — except a failure that came before the script ran, and a Run now whose script the daemon's
stop ended, which is recorded as failed for the stop with nothing of the script.

**The last 50 runs of each task are kept**; older ones are dropped, and deleting the task deletes its runs. A task is
**running** while one of its runs is executing its script, or while a session one of its kept runs started is starting
or working. The rail's Scheduled tasks button counts the enabled tasks, not the running ones (see "Opening and leaving
the page" in `docs/product/scheduled-tasks-page.md`).

## The notification of a run's outcome

**In desktop and browser windows, a run raises a system notification when its outcome’s switch is on.** Each of the
three outcomes has a switch of its own that applies across tasks, in the Scheduled tasks group of Settings’
Notifications section. By
default only a failed run raises one (see "The Scheduled tasks group" in `docs/product/notification-settings.md`).

| Outcome (see "Run records" above) | The notification's title says | Its text |
|---|---|---|
| failed | a scheduled task could not start a session | the task's name and the reason in the application's words; where no account could be used (`no_usable_account`), only that none can run a session, without the list of accounts |
| condition not met | a scheduled task did not start a session | the task's name |
| started | a scheduled task started a session | the task's name and the started session's title |

Where the window does not hold what the text names, it is left out: a window that does not hold the task gives the
reason alone for a failed run, the session's title alone for a started run, and, for a run whose condition was not met,
that the condition was not met and no session started; a started run whose session the window does not hold gives the
task's name alone, or, holding neither, that a session was started. The switches are read as each run is
recorded, so a change applies from the next run. Each open window of the daemon raises its own, under the system's
notification settings and, in a browser, only once the browser allows notifications (see
`docs/product/notification-settings.md`); a notification that cannot be shown is not reported.

**A run's notification takes the place of the earlier one for the same task**, whatever either's outcome, and alerts
again with a banner, rather than adding another; in the macOS application that includes one an earlier window on the
same daemon left. Otherwise it is never taken back: it stays until the user dismisses it or the task's next notified run
replaces it. Where it can be replaced is as for a waiting session's notification (see "What each client
can take back" in `docs/product/waiting-session-notifications.md`): in the Windows application it never is, and in a
browser only one this page itself showed is.

**Choosing it brings forward the window that raised it and opens its Scheduled tasks page on that task**, asking first
where a page form holds changes not saved (see `docs/product/leaving-a-form-with-unsaved-changes.md`). Where that window
has closed since, the main window comes forward and nothing is opened. When and where a click on a notification is seen
is the same as for a waiting session's notification (see "Choosing one" in
`docs/product/waiting-session-notifications.md`).

**The iOS app announces failed runs** for every connected device while the app is running and iOS
allows notifications (see "In the iOS app" in `docs/product/notification-settings.md`). The notification says what a
failed run's says above, and includes the device's name under the title. The global Scheduled tasks tab lists the
selected device’s tasks. Tapping a run notification selects its device and opens the task in that tab, connecting the
device first where it is not connected (see the same section). If a sheet or another task form is open in the tab, the
task opens when the list is visible again.

## Saving a task

Creating or changing a task checks it as a whole, and a task that fails a check is not saved:

- the workspace exists, and the project, where there is one, belongs to it;
- the prompt is not blank: one that is nothing but whitespace once its control and invisible characters are ignored is
  refused as a missing prompt, since a launch would hand the session no task (see "How each agent is given the
  injection" in `docs/product/per-agent-launch-specifics.md`); it is saved without the blanks around it, and so is the
  name. A task whose script step has the condition `never` starts no session and may have a blank prompt;
- a script step's text or file path is not blank (each refused as a missing field); a file path is saved without the
  blanks around it, script text as written; its timeout is 1 to 86,400 seconds;
- an Every week schedule has at least one day; hours, minutes, months and days of the month are in range, and an Every
  year schedule's day is one its month has (29 February included);
- the catch-up window is one of those listed in "What a task holds" above;
- a one-off's time is in the future — when the task is created, and when an edit changes its schedule, so a one-off
  that has run can still be edited otherwise;
- Report to, where given, names a hub session of the task's workspace that the daemon holds, whatever its status:
  whether it can take a session is decided when the task runs;
- the launch settings are checked as opening a session with them would check them, except for what the state of an
  account decides, which is left to each run:
  - **with no account named**, the state of the accounts never refuses the task: it is saved also while every account is
    turned off, not logged in, used up or having its sharing changed;
  - **a named account** is accepted while it is used up or not logged in, and refused when it is missing, is turned off
    or is having its sharing changed;
  - **a named agent** has to be installed and added. With the agent on Automatic, the default agent has to be, or
    another added agent has to be installed;
  - **the model, effort and compatibility switches** are checked against the agent. With the agent on Automatic, that is
    the default agent; while that one is not installed or not added and another added agent is, only the switches are
    checked, and the model and effort are saved as given.

An edit changes only what it names, so two windows editing different parts of one task both land, and it never turns
the task on or off, which is a change of its own. An edit that leaves the schedule as it is keeps the next run already
worked out; one that changes it works the next run out again from that moment.

## When what a task names goes away

- **Deleting a workspace** deletes its tasks and their runs (see "Deleting a workspace" in `docs/product/workspaces.md`), and
  **removing a project** deletes the project's tasks and their runs (see `docs/product/removing-projects.md`).
- **Removing an account** clears it from every task that named it (see `docs/product/removing-accounts.md`). The task
  then has its account on Automatic and keeps to the agent it had: one that named the account alone names that account's
  agent from then on.
- **Deleting a task** stops it running; the sessions it already started stay as they are.

Tasks and their runs are kept in the daemon's database (see `docs/product/files-octoboard-owns.md`) and are not
configuration: a configuration document does not carry them to another machine (see "What is not configuration and
never travels" in `docs/product/configuration-export-and-import.md`).

## The scheduled task tools

Seven of Octoboard's tools (see `docs/product/hub-orchestration.md`) read and change scheduled tasks, named as the
control requests they run: the reads `list_scheduled_tasks` and `list_scheduled_task_runs`, and the writes
`create_scheduled_task`, `update_scheduled_task`, `set_scheduled_task_enabled`, `delete_scheduled_task` and
`run_scheduled_task`. A write is checked and refused exactly as the same change made on the Scheduled tasks page is
(see "Saving a task" above), and reaches every open window the same way.

**Who is offered them, and which tasks each reaches:**

- **A hub session** reaches the tasks of its own workspace: workspace tasks, and the tasks of that workspace's projects.
- **A project coordinator**, independent or reporting to a hub session, reaches only the tasks whose target is its
  own project. It cannot create a workspace task, name another project, or move a task out of its project.
- **A worker** is offered none of them.

A task outside the caller's reach is refused as one that is not among its tasks (this workspace's, or this project's),
whether or not it exists, pointing to `list_scheduled_tasks`. A `project` argument names a project of the caller's
workspace by its id, or by its name where that is unambiguous in the workspace.

**Tasks belong to the user.** Each tool's description and `scheduled_tasks_guide`, the guide a coordinator's role
description and the hub session's instruction file name in place of the tools (see "The guides of the tool
families" in `docs/product/hub-orchestration.md`), tell the agent so: it creates, changes, turns on or off, deletes or runs a task only when the user
asked it to (the `script` argument's description adds that it gives a task a script step only when the user asked for
one, and the `catch_up_hours` argument's that it sets a catch-up window only when the user asked for missed runs to be
made up). They also tell it that the sessions a task starts are the user's own — they report to the user, and the
caller can only share information with them (see `docs/product/information-between-sessions.md`) — unless the task's
`launch.bound_to` names a hub session, which then owns them; and that the writes ask the user first, unless the
user has chosen to have scheduled task changes approved without asking. A worker's role description names neither the guide
nor the tools.

## Reading tasks from a session

`list_scheduled_tasks` takes no arguments. It answers with `tasks`, the tasks within the caller's reach, oldest first,
and `time_zone`, the IANA name of the zone schedules are read in (the daemon machine's, see "Schedules" above), or
`null` where that zone has no IANA name. Each task is shown as:

| Field | Contents |
|---|---|
| `id` | The task's id, which the other tools take as `task`. |
| `workspace` | Its workspace. |
| `project` | Its project, or `null` for a workspace task. |
| `launch` | Its launch settings as stored, `{title?, agent?, account?, model?, effort?, compatibility, bound_to?}`: `title` is the task's name, `account` an account's id, and `compatibility` the switches it holds, by setting id. A setting left out follows the project's, else the workspace's, at each run; with neither `agent` nor `account` the agent is on Automatic, with an `agent` alone its account is, and with an `account` alone the task runs that account's agent (see "The agent and account of a run" above); `null` for `account`, `model` or `effort` is the agent's default account, its default model and its own reasoning effort. |
| `prompt` | The prompt each session it starts is handed; blank only for a task whose script step has the condition `never`. |
| `schedule` | Its schedule, in the shape `create_scheduled_task` takes (below). |
| `enabled` | Whether it is on. |
| `auto_archive` | Whether it archives the sessions it starts automatically (see "Archiving the sessions a run starts" above). |
| `catch_up_hours` | Its catch-up window in hours, in the shape `create_scheduled_task` takes (below); 0 for Off. |
| `script` | Its script step, in the shape `create_scheduled_task` takes (below), with `timeout_seconds` always given; `null` for a task without one. |
| `script_running` | Whether one of its runs is executing its script now. |
| `next_run_at` | When it next runs on its schedule, in epoch milliseconds; `null` for a manual-only task, a one-off whose time has passed, or a task that is off. |
| `last_run_at` | When it last ran, `null` until it first runs. |
| `created_at`, `updated_at` | When it was created and last changed, in epoch milliseconds. |
| `run_sessions` | The sessions its kept runs started, most recent run first, each once, leaving out archived sessions and those the daemon no longer holds. |

`list_scheduled_task_runs` takes `task` and answers with `task` and `runs`, the task's kept runs (see "Run records"
above), most recent first, each with its `id`, `task_id`, `ran_at` (when the run ended, in epoch milliseconds),
`due_at` (the occurrence of the schedule it stands for; `null` for a Run now), `trigger` (`scheduled`, `catch_up` or
`run_now`) and `outcome`:

- `{kind: "started", session, started_independent}` for a run that started the session `session`, where
  `started_independent` is true when the chosen Report to session could not take it and the new session reports
  directly to the user;
- `{kind: "condition_not_met", script}` for a run whose script ended with its condition not holding, so that it started
  no session and did not fail;
- `{kind: "failed", code, params, message}` for a run that started none and failed; a script that ran past its timeout
  fails with `script_timed_out` (`params` holding `timeout_seconds`), one that could not start with
  `script_could_not_start` (`params` holding `detail`, why).

For a task with a script step, each outcome carries `script`, what the script came to — left out of a failure that came
before the script ran and of a Run now whose script the daemon's stop ended: `end`, `{kind: "exited", code}` (`code` `null` when a signal ended it), `{kind: "timed_out"}` or
`{kind: "could_not_start", message}`; `stdout_tail` and `stderr_tail`, the last 16 KB of each; `stdout_cut` and
`stderr_cut`, whether earlier output was cut; and `condition_held`, false for a script that timed out or could not
start.

Neither read asks the user.

## Changing tasks from a session

| Tool | Arguments | What it does |
|---|---|---|
| `create_scheduled_task` | `schedule`, `prompt?`, `launch?`, `script?`, `enabled?`, `auto_archive?`, `catch_up_hours?`, `project?` | Creates a task. `prompt` is not blank, except for a task whose `script` has the condition `never`, where it may be left out; `script` left out or `null` gives the task no script step; `enabled` is true when left out, and a task created off has no next run until it is turned on; `auto_archive` is false when left out; `catch_up_hours` is 0 (Off) when left out. For a hub session, `project` names one of its workspace's projects for a project task; left out or `null`, the task is a workspace task. A coordinator's tool has no `project`: the task is always of its own project, and a `project` naming another, or `null`, is refused. |
| `update_scheduled_task` | `task`, `project?`, `launch?`, `prompt?`, `schedule?`, `script?`, `auto_archive?`, `catch_up_hours?` | Changes a task. At least one of the seven is required, and one left out leaves that part as it is; a call naming only `auto_archive` or only `catch_up_hours` is a valid change. `launch` replaces the task's launch settings whole, so a setting it leaves out goes back to following the project or workspace; `script` replaces the task's script step whole, and `null` removes it; `prompt`, `schedule`, `auto_archive` and `catch_up_hours` replace theirs. `project`, for a hub session only: left out, the task stays where it is; `null` makes it a workspace task; a project moves it to that project of the workspace. A coordinator's tool has no `project`: its task stays of its own project, and a `project` naming another, or `null`, is refused. The task as changed is checked whole, not only its changed parts. It never turns the task on or off. |
| `set_scheduled_task_enabled` | `task`, `enabled` | Turns a task on or off (see "Running a task" above). Turning on a task that is already on leaves its next run as it is. |
| `delete_scheduled_task` | `task` | Deletes a task and its runs; the sessions it already started stay as they are. |
| `run_scheduled_task` | `task` | Runs a task once now, as Run now does, whatever its schedule and whether it is on, leaving its schedule as it is. The call returns once the run has been started; what came of it is the run's record, in `list_scheduled_task_runs`, once the launch has settled. |

`launch` takes the launch settings of the sessions the task starts, as `open_session` takes them (see "The hub
session's tools" in `docs/product/hub-orchestration.md`), each checked as saving a task checks it:

| Field | Contents |
|---|---|
| `title` | The task's name, which is also the name of each session it starts (see "What a task holds" above). Left out or blank, the task has none. The description tells the agent to write it in the user's language (see "Naming the sessions a session starts" in `docs/product/hub-orchestration.md`). |
| `agent` | The agent of the sessions it starts, which every run keeps to. Left out or `null` with no `account` either, the agent is on Automatic: each run starts from the project's default agent, else the workspace's, and goes on to another added agent when none of its accounts can be used. Left out beside an `account`, it is that account's agent (see "The agent and account of a run" above). |
| `account` | An account's id or name among the accounts of `agent`; with no `agent`, among every account, where a name that fits accounts of several agents is refused. `default` or `null` is the agent's default account. Named, the default account included, every run keeps to it and fails when it cannot be used. Left out beside an `agent`, the account is on Automatic: each run starts from the project's account for the agent, else the workspace's, or with **Automatically select an account** on from the one whose weekly quota resets soonest, and takes another account of the same agent when that one cannot be used. |
| `model`, `effort` | A model or reasoning effort the agent offers (`list_agent_models` lists them); blank or `null` is the default model, or the agent's own effort. Left out, the project's, else the workspace's, at each run. |
| `compatibility` | The compatibility switches the task holds, by setting id, each `true` or `false`; a switch left out follows the project, else the workspace, else the application-wide value. |
| `bound_to` | For a project task, the id of a hub session of the task's workspace, its Report to; left out, the sessions report to the user. Not kept for a workspace task. |

`schedule` is an object whose `kind` says which schedule it is (see "Schedules" above), with the fields that kind
needs: `once` with `run_at`, an instant in epoch milliseconds; `hourly` with `minute`, 0 to 59; `daily` and `weekdays`
with `time`; `weekly` with `days`, a non-empty list of `monday` … `sunday`, and `time`; `monthly` with `day`, 1 to 31,
and `time`; `yearly` with `month`, 1 to 12, `day`, 1 to 31 and one that month has (29 for February), and `time`;
`manual` with nothing else. `time` is `{hour, minute}`, an hour of 0 to 23 and a minute of 0 to 59. For example:

```json
{
  "prompt": "Check last night's failed builds and summarize what broke.",
  "schedule": { "kind": "weekdays", "time": { "hour": 9, "minute": 0 } },
  "launch": { "title": "Morning build check", "agent": "codex" }
}
```

An Every year schedule on 15 March at 9:00 is `{ "kind": "yearly", "month": 3, "day": 15, "time": { "hour": 9,
"minute": 0 } }`.

`catch_up_hours` is the task's catch-up window (see "Running a task" above), one of `0` (Off), `1`,
`6`, `12`, `24`, `72` and `168`; any other number is refused as `unreadable_request`.

`script` is the task's script step (see "The script step" above), an object of:

| Field | Contents |
|---|---|
| `source` | What runs: `{kind: "inline", text}`, script text, or `{kind: "file", path, args?}`, an executable file and its arguments, a list of strings (none when left out). The text or path is not blank. |
| `condition` | `always`, `exit_code_zero`, `exit_code_nonzero`, `stdout_not_empty` or `never`. |
| `timeout_seconds` | How long the script may run, 1 to 86400; left out, 600. |

For example, a task that starts a session only when a check prints something:

```json
{
  "prompt": "Look into the failing checks listed below and fix what you can.",
  "schedule": { "kind": "daily", "time": { "hour": 7, "minute": 30 } },
  "script": {
    "source": { "kind": "inline", "text": "./scripts/failing-checks.sh" },
    "condition": "stdout_not_empty",
    "timeout_seconds": 300
  }
}
```

`create_scheduled_task`, `update_scheduled_task` and `set_scheduled_task_enabled` answer with `task`, the task as
stored, in the shape `list_scheduled_tasks` gives, and a `note` saying what was done and whether the task runs on its
schedule: off, so not until it is turned on; on, next running at `next_run_at`; or on with no next run, its schedule
being manual or its one-off time past, so only when run by hand. `delete_scheduled_task` answers with `deleted`, the
task's id, and a `note`; `run_scheduled_task` with `task`, the task's id, and a `note` saying the run was started in
the background and where to find what came of it.

## The user's approval of a session's task change

**Every write is a session request** (see `docs/product/session-requests.md`), unless the user has turned on
**Automatically approve scheduled task changes** (see that section in `docs/product/agent-behavior-settings.md`): the
change is made only once the user approves it. The call waits for the user's answer for up to 8 minutes, with the
caller's hand raised meanwhile, and ends as any request ends — approved, refused, timed out, or withdrawn, the agent
cancelling the call included — with an approval's outcome also written into the caller's session (see "Waiting for the
answer", "How a request ends" and "The outcome message" in `docs/product/session-requests.md`).

**What could never be carried out is refused before the user is asked**, with the reason in prose and no dialog shown:
a task or project that is unknown or outside the caller's reach, a blank prompt (where the task's script step does not
have the condition `never`), a script step that is not one or whose text or path is blank or timeout out of range, a
schedule that is not one or is out of range, a one-off time that is not in the future, a catch-up window that is not
one of those allowed, launch settings that saving the
task would refuse, a Report to that is not a hub session of the task's workspace, an update that names nothing to
change, and a run asked for while the daemon is stopping.

**The change is checked again when the approval is carried out**, the caller's reach included, as the task, its target
and the caller then stand: a task deleted or moved out of the caller's reach meanwhile, a project removed, a one-off time
gone by or an account turned off since the request was made fails the approval, and nothing changes (see "When an
approval cannot be carried out" in `docs/product/session-requests.md`). Once approved, the change is carried out
exactly as the call asked; the user cannot change it in the dialog.

**One request per tool and task.** An update, enable or disable, delete or run request takes the place only of the
caller's waiting request of the same tool for the same task, which is withdrawn; requests about other tasks, or of
another tool, wait beside it. A create names no task, so it takes the place of none: several creates wait side by side
and are answered one by one. A task request never takes the place of the caller's request for a session, nor the other
way round.

**Approving selects nothing.** The task is created, changed, turned on or off, deleted or run — a run starting its
session as Run now does — and no window's view or focus changes.

**With Automatically approve scheduled task changes on, a write is not a request at all**: the change is made at once,
with no dialog, no raised hand and no wait, what it refuses is refused at that moment, and the result is the tool's own.
The setting is read once, when the call is made, and the caller's waiting request of the same tool for the same task is
withdrawn first (see "Approving requests automatically" in `docs/product/session-requests.md`).

## The confirmation of a task change

A plain confirmation, with **Refuse** and a confirm button for what an approval does, and nothing to change:

| The call | Title | Confirm button |
|---|---|---|
| `create_scheduled_task` | "Create a scheduled task?" | **Create task** |
| `update_scheduled_task` | "Change a scheduled task?" | **Change task** |
| `set_scheduled_task_enabled`, turning it on | "Enable a scheduled task?" | **Enable task** |
| `set_scheduled_task_enabled`, turning it off | "Disable a scheduled task?" | **Disable task** |
| `delete_scheduled_task` | "Delete a scheduled task?" | **Delete task**, styled as a destructive action |
| `run_scheduled_task` | "Run a scheduled task?" | **Run now** |

- **One sentence says who asks and for what.** It names the requesting session as a request for a session names it
  (see "The confirmation dialog" in `docs/product/session-requests.md`), what it asks to do, the task, and where the
  task starts sessions — a session in a project of a workspace, or a hub session in a workspace — after the change. The
  task is named as a task is called (see "What a task holds" above): a task to create by what it would be saved with,
  any other by the window's list of tasks, and by its id, as code, where the window does not hold that task. A project
  or workspace the window does not know is named by its id.
- **A delete** adds that the task will not run again and that the sessions it already started stay as they are.
- **An update** adds which parts of the task it changes: the prompt (clearing it included), the schedule, the launch
  settings, the automatic archiving, the catch-up of missed runs, the script, and where it starts sessions — the last
  only where the window holds the task to compare with. An update that sets the prompt (once trimmed), automatic
  archiving, the catch-up window or the script step to what the task already has does not count as changing it.
- **The catch-up window is left out of the sentence and the list** where the task's schedule — the one the request
  sets, else the existing task's as the window holds it — is Manual only, which has no runs to miss.
- **A list of the new values** follows for a create, and for an update for what it changes: **Name**, for an update
  whose launch settings give the task a name; **Runs**, the schedule as the Scheduled tasks page words it, in the zone
  schedules are read in; **Enabled**, On or Off, for a create only; **Archive sessions automatically**, On or Off, for a
  create, and for an update that changes it; **Catch up missed runs**, Off or the window — in hours up to 24 hours, in
  whole days above ("6 hours", "3 days") — for a create, and for an update that changes it; **Prompt**, Removed, for an update that clears the prompt; the script step,
  for a create of a task with one and for an update that changes it — **Script**, Removed, for an update that removes
  it, else, for a file script, **File path**, written as the window writes the daemon host's paths, with the home
  directory as `~` where those are written so (see "How paths are shown" in `docs/product/settings.md`), and, where it has any, **Arguments**, one to a line,
  each as code read left to right, then **Start a session**, the condition as the Scheduled tasks page words it, and
  **Timeout**, in words in the largest unit that holds it in whole numbers ("10 minutes"); and
  the launch settings the task names — **Agent**, which is **Automatic** for a task that names neither an agent nor an
  account, and the account's own agent for one that names an account alone (not listed where that is the default
  account, which every agent has),
  **Account**, which is **Automatic** for a task that names an agent and no account (the default account by the name the
  account pickers give it where the task names the agent, else "Default"), **Model**, **Reasoning effort** (an explicit
  default shown as the default), **Report to** (a project task only, by the session's displayed name), and each
  compatibility switch the task holds, named as the session dialog names it and valued On or Off, in the order the agent
  declares its switches, then any it does not declare, by id. A setting the task leaves open is not listed, but for
  those two **Automatic** values. Where the agent is Automatic and the task holds a model, a reasoning effort or a
  compatibility switch, a note under the list says that these apply only to the default agent. The launch settings are
  shown as the task would be saved with them, after the daemon's checks. Every value is plain text; one the window
  cannot name is shown by its id, as code.
- **The prompt the session wrote**, for a create and for an update that changes it as counted above, where it is not
  blank, is in a
  disclosure folded away under the list, titled "Prompt written by the session" (see "The confirmation dialog" in
  `docs/product/session-requests.md`).
- **The script text the session wrote**, for a create or an update that carries an inline script, is in a disclosure
  folded away under the prompt's, titled "Script written by the session", shown as that one shows the prompt, whole and
  read left to right whatever the window's direction, since approving runs it. A file script's path and arguments are
  in the list instead. A request to turn a task on or off, delete it or run it carries no text of the agent's and has
  no disclosure.
- The text wraps anywhere, so a long name or id does not widen the dialog.

**A task request the window cannot describe is not offered** — one lacking the task it acts on or what it creates or
changes, or carrying a schedule of a kind, a script source of a kind or a script condition this version of the
application does not know — as any request the window cannot describe (see "The confirmation dialog" in
`docs/product/session-requests.md`). From an older daemon of the same generation, which does not carry an update's new
prompt among the request's details, an update's prompt is read from the request's own text.
