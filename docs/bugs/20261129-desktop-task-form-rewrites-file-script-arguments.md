> Severity: Moderate

# The desktop task form rewrites a file script's saved arguments on an unrelated edit

## Symptom

Saving a change to any part of a scheduled task's script step (its timeout, its condition, its path) on the desktop
Scheduled tasks page resends the file script's arguments as re-read from the Arguments field, so an argument that
contains a line break is split in two and an empty or whitespace-only argument is dropped.

## Reproduction steps

1. Create a scheduled task whose script is a file with the arguments `["first\nsecond", "", "--flag"]`, which the field
   cannot express, through a session's scheduled task tool (`create_scheduled_task` with a `script` whose `source` is
   `{"kind": "file", "path": "/usr/bin/true", "args": ["first\nsecond", "", "--flag"]}`), approving the request.
2. Open the task on the desktop window's Scheduled tasks page, Settings tab.
3. Change only Timeout (for example from 10 to 11 minutes) and press Save.
4. Read the task back (`list_scheduled_tasks`, or the task's `scheduled_task_upserted`).

## Expected vs. actual

- Expected: the arguments are still `["first\nsecond", "", "--flag"]`: a save sends only the parts the user changed, so
  a change made elsewhere to another part stands ("The form" in `docs/product/scheduled-tasks-page.md`: "Only the parts
  changed are sent"), and the arguments were not changed.
- Actual: the arguments become `["first", "second", "--flag"]`.

## Environment

The desktop window (main, remote or browser) against a daemon with the script step (after 0.1.0-beta.9). Any task whose
file script has an argument with a line break, or an empty or whitespace-only argument, which only a session's tool
call (not the form) can save.

## Scope of impact

Users of the desktop Scheduled tasks page who edit such a task's script step; the script then runs with other arguments
than were saved. Workaround: change the task through a session's tool instead of the form. The iOS app does not have
this defect.

## Leads

- Verified (code read): `fieldsOf` shows the arguments as `args.join("\n")`
  (`packages/ui/src/scheduledTasks/taskFields.ts`, the `scriptArgs` field), and `scriptOf` rebuilds them with `argsOf`
  (`packages/ui/src/scheduledTasks/scriptText.ts`), which splits on line breaks and leaves out lines of only whitespace.
- Verified (code read): `useTaskDraft` sends the whole script whenever the script built from the fields differs from
  the one built from the saved task's fields, so a change to any other script field sends the converted arguments.
- Inferred: the steps above have not been run on a desktop build; the outcome follows from the code read.

## Acceptance criteria

- [ ] Saving a change to the timeout, condition or path of a task whose file script has arguments with a line break or
      empty arguments leaves those arguments exactly as saved.
- [ ] Editing the Arguments field itself still saves the arguments as the field's rules say (one per line, blank lines
      skipped).
- [ ] A unit test pins the first criterion.
