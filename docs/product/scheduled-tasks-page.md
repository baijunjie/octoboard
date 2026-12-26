# The Scheduled tasks page

Every window of a daemon — the main window, a remote window and a browser — has a **Scheduled tasks page**, where that
daemon's scheduled tasks are listed, created, changed, run, turned on and off, and deleted, and where each task's runs
are read. What a task is, how it runs and what saving one checks are in `docs/product/scheduled-tasks.md`. The page is a
page of the window as a workspace's sessions are, and takes their place while it shows, as the Remote devices page does
(see `docs/product/remote-devices-page.md`): the sidebar lists the tasks instead of a workspace, and the content area shows
the selected task instead of a session. The page is there only while the window's daemon can be used; while it cannot
(see "Without the local daemon" in `docs/product/remote-devices-page.md`), the window has no Scheduled tasks button and
no page.

## Opening and leaving the page

The page is opened by:

- the rail's **Scheduled tasks** button, a clock, directly above the Remote devices button where the window has one
  (see "The rail" in `docs/product/window-layout.md`). The button only opens the page: pressed while the page shows, it
  does nothing. While the page shows, the button is drawn with a filled circle behind its glyph and tells assistive
  technology it is the current item, and no workspace's avatar is marked current. **A green badge counts the enabled
  tasks** — every task switched on, whether or not one is running and whether or not it has a run to come, so an
  enabled one-off already past or an enabled manual-only task counts too — placed as the waiting count's and shown only
  while at least one is (99+ beyond 99). Its tooltip and name are Scheduled tasks, followed while any is enabled by how
  many are;
- choosing the notification of a run's outcome, which opens the page on that task (see "The notification of a run's
  outcome" in `docs/product/scheduled-tasks.md`).

**The page is left by going to another place of the window**, as the Remote devices page is (see "Opening and leaving
the page" in `docs/product/remote-devices-page.md`): a workspace's avatar on the rail, the current workspace's included,
anything that changes the current workspace or the selected session, Back and Forward to a place without the page, a
run's session chosen on the page, the Remote devices button, or Quote in the file viewer or the Find in files preview. One of the two pages shows at a time. `Escape` does not
leave it. What the window showed before is kept as it was while the page shows, and is there again once it is left. The
page goes away, whatever its form holds, when the daemon stops being usable — it turns out to be of another version, or
refuses the window's key.

**Leaving the page, or choosing another task, while the form holds changes not saved asks first** (see
`docs/product/leaving-a-form-with-unsaved-changes.md`).

**The page is part of the navigation history** (see `docs/product/navigation-history.md`): opening it is a visit, and so
is choosing another task on it. Opening a new task's form is not. A place naming a task that no longer exists is passed
over.

**Which task the page shows when it opens**: the one last chosen on it, remembered for the daemon across launches,
while it still exists, else the first.

## What the page shows

The top bar keeps **Back**, **Forward** and the sidebar toggle, which reads **Show scheduled tasks** or **Hide scheduled
tasks**. Its breadcrumb is **Scheduled tasks** followed by the shown task's name, or Scheduled tasks alone while a new
task is being made or there is none. There are no panel toggles and no right pane on the page.

Nothing but the frame is drawn, in the sidebar and in the content area, until the tasks have been read.
A late list or save reply cannot undo a newer change or bring back a deleted task. If a change arrives while the
list is being read, the window reads the list again.

**Times are read in the daemon's time zone.** Every time on the page — schedules, next and last runs, the runs' times —
is shown in the time zone the daemon reads schedules in, and the form's times are entered in it. Where that zone is not
the window's own, the times are followed by the zone's short name, the header says which zone the times are in, and the
form's time fields say so under them; where the daemon names no zone, the window's own is used.

### The list of tasks

The sidebar lists the tasks, oldest first. It is the sessions' sidebar, docked, resized, hidden, floating and opened as
a drawer as that one is (see `docs/product/pane-docking.md` and `docs/product/sidebar-drawer.md`). To assistive
technology it is named Scheduled tasks; the dimmed area behind the drawer is named Close scheduled tasks.

- **Its header** reads **Scheduled tasks**, with a **+** button, New scheduled task. With no workspace it is unavailable,
  its reason saying to add a workspace first, since a task starts its session in one (see
  `docs/product/controls-unavailable-for-a-reason.md`).
- **One row for each task**: a leading glyph that shows its state, its name, then under the name one quiet line with its
  schedule in a few words ("Daily 9:00 AM", "Mon, Wed, Fri 9:30 AM", "Monthly, day 15 9:00 AM", "Yearly, Mar 15 9:00
  AM", "Hourly :15", "Manual", or a one-off's short date and time; an hourly schedule at minute 0 reads "Hourly, on the
  hour", and at any other minute gives the minute in two digits in the language's own digits and notation, such as
  "Hourly :15", 每小时 15 分 or 毎時 15 分), then the name of the workspace or project it starts a session in, and at the line's
  end how long until it next runs, in one unit ("in 3 days", "in 2 hr", "in < 1 min"), whose tooltip is the exact time.
  A disabled task's line ends with **Off**; a task with no next run has nothing there. The glyph is an alarm clock for
  an enabled task (**Enabled**), the same clock crossed out in grey for a disabled one (**Off**), and the grey spinner
  while the task is running, enabled or not (**Running**; see "Run records" in `docs/product/scheduled-tasks.md`), which
  holds still with reduced motion. Hovering over it shows the state in words. Every glyph takes the same place, so the
  names stay in one column as states change, and a disabled task's name keeps the colour of the others. The name takes
  one line: one too long for the row fades at its end and scrolls while the pointer is over it, as a session's title
  does. As in a session row, the ⋮ menu folds away while the row is not hovered, focused or selected, leaving the name
  the row's whole width, and slides in at the end of the name's line when it is. A part of the line under it too long
  for the row fades, with the whole line in its tooltip. To assistive technology the row is named by the task and its
  state, and described by its target, its schedule in words and its next run's time; a disabled task that is running is
  described as Off too. The row of the task the content area shows is marked as the selected one, and choosing a row
  shows that task.
- **A row's ⋮ menu**, also opened by a right-click on the row, holds **Run now** (unavailable while that task's own Run
  now is being asked for), **Enable** or **Disable**, and, after a separator, **Delete**.
- **With no task**, one compact empty row says there are no scheduled tasks yet; pressing it starts New scheduled task,
  and with no workspace it is plain text (see "The compact row" in `docs/product/empty-states.md`).
- **When the tasks could not be read**, a compact failure row stands in the list's place, with its own **Try again**
  where trying again can help.

While the page shows, resting the mouse on a workspace's avatar does not float the sidebar in. In a window too narrow for
the sidebar to dock, choosing a task, or starting New scheduled task, closes the drawer, as choosing a session does.

### A saved task

The content area shows the selected task under a header, then two tabs, **Settings** and **Run history**.

**The header** holds:

- the task's name, as the page's heading, with an **Off** badge beside it while the task is disabled and a **Running**
  badge with a spinner while it is running (see "Run records" in `docs/product/scheduled-tasks.md`), and **Run now**,
  there whatever the schedule and whether the task is enabled, and showing that it is under way while its request awaits
  the daemon's answer;
- under the name, one quiet line: a glyph and the name of the workspace (a workspace task) or the project (a project task),
  then the schedule in words ("Every day at 9:00 AM", "Mon, Wed, and Fri at 9:30 AM", "On day 15 of every month at 9:00
  AM", "Every year on March 15 at 9:00 AM", "Every hour at minute 15", "Once, …", "Manual only");
- a card with two figures, side by side or stacked where the area is narrow: **Next run**, a countdown in up to two
  units ("in 2 hr 15 min") with the exact time under it, or **Off** for a disabled task, or **None** where there is no
  next run; and **Last run**, how long ago with a mark of what came of it (a check for a run that started a session, a
  muted minus for one whose script's condition was not met, an alert for one that failed) and the exact time under it,
  or **Never**. The countdown and the time ago are hidden from
  assistive technology, which reads the times under them;
- where the daemon's zone differs from the window's, a line saying which zone the times are in.

**Settings** holds the form (see "The form" below) and under it, in a card of its own, the **Delete scheduled task** row
with **Delete**. **Run history** holds the runs (see "Run history" below). Switching between the tabs keeps what was
changed on the form and not saved; the tab chosen is kept as another task is chosen.

**Run now**, from the header or the row's menu, runs the task once (see "Running a task" in
`docs/product/scheduled-tasks.md`); a request the daemon refuses is an error alert titled that the task could not be
run. What the run then does is recorded in Run history, and announced by a notification only where that outcome's switch
is on (see "The notification of a run's outcome" in `docs/product/scheduled-tasks.md`).
**Enable** and **Disable** turn the task on or off at once; a refusal is an error alert titled that the task could not be
enabled, or disabled.

**Delete**, from the Settings tab or the row's menu, asks first, in a destructive confirmation naming the task and saying
it will not run again and that the sessions it already started stay as they are; confirmed, it deletes the task and its
runs. The page then shows the first task, or, with none left, the empty state.

### Run history

The task's kept runs, most recent first, in a card, each with a mark of what came of it, when it ran and what started it
(**Scheduled**, **Catch-up** or **Run now**), then its outcome:

- **Started**, followed by the session it started as a link: choosing it leaves the page and selects that session, as
  choosing it in the sidebar would. A session the window no longer holds is said to no longer exist, with no link. A run
  that started independent says the session started without reporting to a hub session, because the one it was to
  report to could not take it.
- **Condition not met, no session started**, with a muted minus as its mark, for a run whose script ended with its
  condition not holding; it is not a failure.
- **Could not start a session**, with a **Details** button whose popover holds the reason in the application's words,
  the one thing to do about it and what more there is, such as the raw text (see "Failures shown on the screen" in
  `docs/product/error-alerts.md`). Where no account could be used, the reason is a sentence followed by a list, one item
  for each account passed over, or added agent that is not installed, with why (see "The agent and account of a run" in
  `docs/product/scheduled-tasks.md`). Where the thing to do has a control that opens it, the popover ends with that
  control, which stays in view while a long reason scrolls above it: the button the error alert would have, **Manage
  accounts** or **Add agent**, which closes the popover and opens Settings on Agent accounts, or the **Download Git**
  link (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`). No reason is written into the run's
  line itself.

**A run whose script ran says what the script came to**, under its outcome (see "The script step" in
`docs/product/scheduled-tasks.md`):

- one quiet line saying how the script ended — that it exited with its code, that a signal ended it, that it timed out,
  or that it could not start — followed, for a script that exited, by whether its condition was met; a condition-not-met
  run leaves that part out, its outcome already saying so;
- where the script wrote anything, a **Script output** disclosure, folded away to begin with, holding **Standard output**
  and **Standard error**, each only where there is some, as the end the daemon kept, under a note saying earlier output
  was cut where it was. Each is shown as written, as plain text, in a block at most 40% of the window's height that
  scrolls within itself, with a button that copies the whole of it;
- for a script that could not start where the system gave a reason, the disclosure is titled **Why it could not start**
  and holds that reason, in the same kind of block, above any output.

A run announced while the history is being read prompts another read of that task's complete history. A late
reply cannot remove the new run, and the first run announced alone never stands in for the full history.

With no runs, the card says there are none yet. Nothing is drawn until the runs have been read; when they cannot be, a
failure takes the card's place, with **Try again** where trying again can help.

### Adding a task

**New scheduled task** — the sidebar header's **+**, the empty row or the empty state's button — shows a blank form in
the content area, headed **New scheduled task**, with focus in its Name field, and no tabs. It starts on the current
workspace (else the first) as a workspace task with its agent on **Automatic**, with an Every day schedule at 9:00, Catch up
missed runs Off, enabled; switching to Once starts the date and time at the next full hour, to Every month starts on
today's day, to Every year on today's month and day, and to Every week on Monday. Its **Save** creates the task and then
shows it; **Cancel** returns to the task shown before, or to the empty state.

### With no task, and with no workspace

With no task, the content area shows only the empty state, centred (see "The full panel" in
`docs/product/empty-states.md`): a clock, the heading **No scheduled tasks yet**, as the page's heading, a description explaining
that the user can create a task manually or ask an agent to create it, and **New scheduled task** as its action.
The description also explains that the task starts a session at the scheduled time and sends it the prompt.

With no workspace, the empty state is headed **No workspaces yet**, with a line saying a scheduled task starts its session
in a workspace, and **New workspace** as its action, which opens the new-workspace dialog (see `docs/product/workspaces.md`).

### When the tasks cannot be read

A listing that fails takes the content area as the failure of a whole subject, with **Try again** (see "Failures shown
on the screen" in `docs/product/error-alerts.md`), and the sidebar shows its failure row; no error alert opens. The tasks
are read again whenever the window's connection to the daemon is made again.

## The form

The form holds a task's fields, whose meaning and rules are in `docs/product/scheduled-tasks.md`, in three cards, with
**Save** and **Revert** (**Save** and **Cancel** for a new task) in a bar pinned along the bottom of the content area, so
they stay in view while the form scrolls.

- **Session**: **Workspace** and **Project**, side by side where the card is wide enough; Project lists **None (hub
  session)**, which makes a workspace task, then the chosen workspace's projects; changing the workspace sets Project back to
  None (hub session) and resets the reporting choice to direct reporting to the user. Then **Name**, whose empty
  field previews the session's default name, saying it names the task and the sessions it starts; **Agent**, with its
  account picker unless it is on Automatic (see "The agent picker" below); **Report to**, for a project task only (see
  below); **Prompt**, whose placeholder asks what the agent should do. A note says each session receives it as its
  opening task. The prompt is required unless the Script card holds a script with Start a session set to Never. In that
  case the note adds that the prompt is optional. The prompt is followed by **Archive sessions automatically**, a switch
  that is off for a new task. The switch and the Script card are shown only when the daemon supports them (see "A
  version mismatch" in `docs/product/remote-daemons.md` and "Archiving the sessions a run starts" in
  `docs/product/scheduled-tasks.md`). While off, its description says that turning it on archives each session a run
  starts once its first turn ends. While on, it says that each such session is archived once its first turn ends, a turn
  that stopped to wait for the user and went on once answered included, that a session whose first turn is cancelled,
  fails, is declined or stops at the usage limit is not archived, and that a session that reports to a session archives
  itself when it reports done. Unless the agent is on Automatic, the card ends with the session dialog's **Advanced**
  section and its note on what is inherited (see "The session dialog" in `docs/product/opening-sessions.md`).
- **Script**, the task's script step (see "The script step" in `docs/product/scheduled-tasks.md`), shown only to a daemon
  that has it ("A version mismatch" in `docs/product/remote-daemons.md`): **Source**, **None**
  for a task without one, the choice for a new task, **Script text** or **File**. Script text shows a multi-line
  monospace **Script text** field, saying the script runs in the login shell, or in PowerShell on Windows, in the
  project's folder, or the workspace's for a workspace task; it is saved as written. File shows **File path**, read left to
  right once it holds text and saying the file is an executable started directly rather than through a shell, saved
  without the blanks around it, and **Arguments**, a multi-line monospace field reading No arguments while empty and
  taking one argument to a line: blank lines, those of only whitespace included, are skipped, and every other line is
  an argument as written, its spaces included. Saved arguments the field cannot hold as they are (one with a line
  break, or a blank one, which only a session's tool saves) are shown one to a line and kept exactly as saved while
  Arguments reads as they were shown, so a change to another part of the script does not rewrite them. File path shows a saved path as the window writes the daemon host's
  paths, with the home directory as `~` where those are written so (see "How paths are shown" in
  `docs/product/settings.md`), but only where saving what it shows would give the stored path back, so a path stored
  with a literal `~` is shown as stored; a leading `~` typed in it is saved as the daemon host's home directory, where
  the window knows it, since the file is started with no shell to expand it. What was
  typed in each source is kept while another
  is picked. With a source chosen, **Start a session**, the condition: **Always**, **When the exit code is 0**, **When
  the exit code is not 0**, **When standard output is not empty**, or **Never, only run the script**, Always for a new
  script; and **Timeout**, a number with its unit, **Seconds**, **Minutes** or **Hours**, side by side where the card is
  wide enough, saying the script is stopped if it runs longer. A new script's timeout is 10 minutes, and a saved one
  opens in the largest unit that holds it in whole numbers. The number is kept between 1 and the most its unit allows
  within a day (86,400 seconds, 1,440 minutes or 24 hours), and changing the unit keeps the number, lowered to that
  most where it is over it.
- **Schedule**: **Runs**, the kind of schedule — Once, Every hour, Every day, Weekdays, Every week, Every month, Every
  year, Manual only — then the fields that kind needs, in two columns where the card is wide enough: **Date and time**
  for Once; **Minute past the hour** (0 to 59) for Every hour; **Time** for Every day, Weekdays, Every week, Every month
  and Every year; **Day of month** (1 to 31) for Every month, which for days 29 to 31 notes that a month without that
  day runs on its last day; **Month**, the months by name, and **Day**, in a row of their own below, for Every year, Day
  going up to the most days the month ever has (29 for February), lowered to fit when a shorter month is chosen, and
  noting for 29 February that in a year without it the task runs on 28 February; and **Days**, the days of the week as
  checkboxes, Monday first, for Every week. The date and time fields are the application's own (see "Date and time
  fields" in `docs/product/question-fields.md`). Then **Catch up missed runs**, a select of Off, 1 hour, 6
  hours, 12 hours, 24 hours, 3 days and 7 days, saying that a run missed while the application was not running or the
  computer was asleep is made up once if it was due within that time (see "Running a task" in
  `docs/product/scheduled-tasks.md`); it is not shown for Manual only, nor for a schedule of a kind the window does not
  know, nor, as the Script group is not, to a daemon that does not have it. Then **Enabled**, a switch, saying the task runs on its schedule, or will once turned on.

**Report to** defaults to direct reporting to the user and lists the workspace's hub sessions that are neither archived
nor still starting, each with its colour. A saved hub session outside that list remains visible while selected, and
an untouched form preserves the choice. An archived session carries the Archived badge, and a run with that choice starts
an independent session that reports directly to the user. The field displays the default when the window has no record
of the saved hub session.

- **Save** is available whenever the form would save something other than what is saved — always, for a new task — and
  is disabled only then or while a save is under way. Only the parts changed are sent, so a change made elsewhere to
  another part stands; the script step is one part, sent whole, or as removed where Source is set back to None. A save that fails is an error alert titled that the scheduled task could not be saved, and leaves
  the form as it was.
- **Revert** drops what was changed; **Cancel** drops the new task. Neither asks.
- **What is wrong with a field is said under it** once the field was edited and then left, and from a pressed Save on:
  a blank prompt where one is required, blank script text, a blank file path, a missing date and time or time, a one-off's time not in the future (checked only while the schedule
  is being changed), no day chosen for Every week, and a chosen account that is turned off. Pressing Save while
  anything is wrong saves nothing and moves focus to the first such field. A chosen account that is not logged in or has
  used up its quota is accepted, being decided when the task runs, and so is whatever state the accounts are in while
  the account is on Automatic.
- **A part not changed follows the saved task** when that changes elsewhere — another window's edit, Enable or Disable
  from the row's menu, an account removed — and a changed part the saved task comes to match follows it again from then
  on. A part being edited keeps the user's value, except that an account picked but not yet saved that is then removed
  puts the account picker back on Automatic (see "The agent picker" below) rather than on another account. What is
  changed while a save is under way is kept as a change once the save lands; a save that fails leaves its values on the
  form as changes.
- **A task whose script step this window cannot read in full**, from a newer daemon: a source of a kind it does not
  know shows Source empty, with no Start a session or Timeout, and the script step is left as it is, nothing of it sent,
  until a known source is picked; a condition it does not know shows Start a session empty and is kept, sent as it is
  with any other change to the script step, until one is picked.
- **A task whose agent or account can no longer be picked** shows both pickers empty, saying the agent or account it
  uses is no longer available and to choose another, with the Advanced section unavailable; it is saved as it is until
  one is picked. Automatic can be picked there too.

### The agent picker

**Automatic** is the first choice of the Agent picker, ahead of the agents that can be picked, and the one a new task
starts on. With it, each run picks the agent (see "The agent and account of a run" in
`docs/product/scheduled-tasks.md`); the account picker and the **Advanced** section are not shown, and a description
under the picker says that a run uses the default agent, or another added agent if none of its accounts can be used. The
model, reasoning effort and compatibility switches follow the project or workspace.

**With an agent picked, its account picker starts with an Automatic of its own**, ahead of the agent's accounts and
selected to begin with, shown also when the agent has only one account. With it, each run takes a usable account of that
agent and never another agent, and a description under the pickers says that each run uses one of the agent's available
accounts. An account picked instead, the default one included, is the one every run keeps to. Automatic carries an icon,
which tells it from an account of the same name. The session dialog's account picker has no such choice.

- **Picking an agent** in place of Automatic, or in place of another agent, shows its account picker on Automatic, and
  the Advanced section, whose model, reasoning effort and compatibility switches are that agent's and can be changed
  whether or not an account is picked. Saved with the account on Automatic, the task names the agent alone.
- **Switching the agent to Automatic and back** to the saved task's agent finds the account the task was saved with, or
  Automatic where it was saved with none; back to any other agent, it finds the account picked for it on the form.
  Either way it finds Automatic where that account has since been removed. The model, reasoning effort and compatibility
  switches of each agent are as the form held them. Saved with the agent on Automatic, the task names none of these.
- **A saved task that names only an account** shows that account and its agent.
- **A saved task whose agent is on Automatic and that holds a model, reasoning effort or compatibility switches of its
  own**, which only a session's tool makes, keeps them, unseen, until an agent is picked.
- **A saved task that names an agent and no account** shows its account on Automatic; one that names the default account
  shows that account.

## Values a newer daemon sends

A schedule of a kind this window does not know is shown as no schedule: the row and the header show the target alone,
and the form's Runs select is empty, with no field after it; the schedule is left as it is unless another kind is
picked. A catch-up window this window does not list is added to the Catch up missed runs select, in hours up to 24
and in whole days above where it is a whole number of days, while it is the task's value. A script source of a kind the
window does not know, and a script condition it does not know, are shown empty
and left as they are until a known one is picked (see "The form" above). A run's trigger of a kind the window does not
know is left blank, an outcome it does not know shows no mark and no outcome, and a way a script ended that it does not
know leaves out the line saying how it ended (see `docs/product/values-a-newer-daemon-sends.md`).

## Keyboard and assistive technology

- **Opening the page moves keyboard focus into it**, once the tasks have been read or could not be: to a new task's
  Name field while one is being added, otherwise to the page's first control. It does not while a dialog is open, nor
  where focus is already in the page, nor while the narrow window's drawer is open over it, where focus moves in once
  the drawer closes. A page opened with the mouse shows no focus ring there.
- **The content area is a region of its own** in the `F6` cycle, right after the sidebar (see "Moving focus between
  regions with F6" in `docs/product/moving-focus-between-regions.md`), named by the page's heading: the task's name, New
  scheduled task, or the empty state's heading. Where the window would hand focus to the conversation view, it hands it to the
  page.
- **Each button and menu is named with its task**: "Run now: Nightly backup check", "Delete Nightly backup check", and the
  row's ⋮ "Actions for scheduled task Nightly backup check".
- **Focus mode's shortcuts do nothing** while the page shows (see "The focus mode shortcuts" in
  `docs/product/focus-mode.md`).

## In the iOS app

The **Scheduled tasks** tab lists the connected device's tasks. Opening a task shows its header, Settings and
Run history. A new task has a form of its own. The app shows and saves everything above, with these differences:

- In an iPad window at least 680 pt wide, the task list stays beside the form or run history in either orientation.
  A run notification selects its task. Otherwise the first task opens when there is no selection. Choosing another
  task or starting a new one asks before discarding edits. Keeping the edits also keeps the original selection.
  While creating a task, cancel or save before choosing another row. Rotation preserves the draft, the selected
  view and the bottom tabs. On iPhone and in narrower windows, opening a task pushes its detail and hides the tabs.
- **The Running mark** is a small spinner after the task's name in the list, read as part of the row's description,
  and a **Running** badge beside the name in the header.
- **The form's cards are the form's groups**: the Session card's fields in groups, ending with the prompt; **Archive
  sessions automatically** as a group of its own after them; the **Advanced** section, its switches included, as a
  group of its own after that; then **Script**, then Schedule. The script's text, file path and arguments are plain
  multi-line fields in a monospaced face, read left to right once they hold text; the Timeout is a number with a
  stepper and its unit chosen below it. Save and Revert are the screen's toolbar buttons rather than a
  pinned bar, and a problem is said under its field from a pressed Save on, focus moving to the prompt where it is the
  first, and VoiceOver announcing any other.
- **The schedule's group** has an Every year schedule's **Month** chosen from a menu and its **Day** a number with a
  stepper going up to the most days the month ever has; **Catch up missed runs**, a menu, is a group of its own after
  it, with its description under it, and is not shown for Manual only.
- **A save sends only the parts changed**, as above: a task's script step, automatic archiving and catch-up window,
  which the form shows whether or not they are edited, are sent only where they were, so saving another part never
  clears or rewrites them.
- **Run history** keeps each stream's original lines in a separate block up to 240 pt tall. Swipe horizontally to
  read long lines and vertically to see more lines. The explanation under **Why it could not start** wraps.
  **Copy** stays at the top right of each block as it scrolls. At the far right, space after the last character
  keeps it clear of the button. Copy includes all the text the daemon kept, including the final line break that
  the display omits.
- **A failed run's reason** is shown in place, behind a disclosure: where no account could be used, the sentence and
  then a line for each account passed over, or added agent that is not installed, with why. Under it is the one
  thing to do about it, for every failure the desktop's **Details** gives one for. Where that is done in the agent
  accounts, as for an account that is turned off, a line saying to go to Agent accounts in Octoboard's Settings on the
  connected computer stands in place of the **Manage accounts** or **Add agent** button.
- **A session's request to create or change a task** shows a file script's path as the form does and each argument on
  a line of its own, outlined, so an argument holding spaces or a line break, or an empty one, shows where it begins
  and ends.
