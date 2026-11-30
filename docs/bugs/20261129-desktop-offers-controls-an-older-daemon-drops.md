> Severity: Major

# The desktop offers controls an older daemon of the same generation silently drops

## Symptom

Against a daemon released earlier in the same protocol generation (0.1.0-beta.9 and earlier), the desktop window offers
the scheduled task form's Script group and Archive sessions automatically switch, and Settings' notification group
switches, although that daemon drops those request fields without a word, so a task saved as gated on a script starts
its session at every run.

## Reproduction steps

1. Install or run an `octoboardd` of 0.1.0-beta.9 (protocol generation 5) and connect to it from the current desktop
   application as a remote daemon, in a remote window. (A browser connected to that daemon is served the daemon's own
   UI, of its own release, so it does not show this.)
2. Open the Scheduled tasks page, add a task with a Script whose Start a session is **Never, only run the script**, a
   prompt, and the Manual only schedule, and save it.
3. Press **Run now**.
4. Open Settings > Notifications in the same window and turn **Notify when a run starts a session** on.

## Expected vs. actual

- Expected: against that daemon the form shows neither the Script group nor Archive sessions automatically, and the
  Notifications section shows none of the Sessions and Scheduled tasks group switches, since a client never offers a
  control whose request field an older daemon of the same generation would silently ignore
  (`docs/conventions/protocol-and-contracts.md`, "Versions and compatibility").
- Actual: the controls are offered; the task is saved without its script, Run now starts a session, and the switch
  write is dropped while the window shows the switch as it was before.

## Environment

The desktop application's remote window against a daemon of protocol generation 5 released before the script step and
the notification switches (0.1.0-beta.9 and earlier). The same holds for any other setting a released daemon of the
generation does not send.

## Scope of impact

Users connecting the desktop application to an older daemon of the same generation: a scheduled task they believe is
gated on a script runs its agent session at every run. No workaround in the window but updating that daemon.

## Leads

- Verified (code read): `packages/ui/src/scheduledTasks/ScheduledTaskForm.tsx` renders the Archive sessions
  automatically row and the Script card unconditionally.
- Verified (code read): `packages/ui/src/store/defaultSettings.ts` fills `notify_session_waiting`,
  `notify_scheduled_task_failed`, `notify_scheduled_task_condition_not_met` and `notify_scheduled_task_started` from
  their defaults where the daemon does not send them, so Settings shows the switches as present.
- Verified (doc read): `docs/product/remote-daemons.md` ("A remote daemon of the same protocol generation…") states
  the current behaviour, that a setting an older daemon does not send "shows and behaves with that meaning"; that
  paragraph changes with the fix.
- Verified (code read): `ScheduledTaskForm.tsx` shows the Catch up missed runs picker for every kind but Manual only,
  with no check that the daemon has the window; a daemon of 0.1.0-beta.9 sends no `catch_up_hours` and made up any
  missed run up to 24 hours old, so the form's Off is untrue there.
- Inferred: a daemon of 0.1.0-beta.9 drops `script` and `auto_archive` from `create_scheduled_task` and
  `update_scheduled_task`, and the four notification fields from `update_settings`, since its request types do not
  deny unknown fields; the iOS app gates the same controls on the daemon sending
  `notify_scheduled_task_condition_not_met` (`DeviceStore.scriptStepOffered`).

## Acceptance criteria

- [ ] Against a daemon that does not send `notify_scheduled_task_condition_not_met`, the scheduled task form shows no
      Script group and no Archive sessions automatically switch.
- [ ] Against such a daemon, Settings' Notifications section and its search show none of the four notification
      switches.
- [ ] Against a daemon that does not send `catch_up_hours` on its scheduled tasks, the form shows no Catch up missed
      runs picker (the iOS app offers it only where a listed task carries the field:
      `ScheduledTaskStore.catchUpOffered(for:)`).
- [ ] Every other daemon-held setting a released daemon of the generation does not send is likewise not offered to it.
- [ ] `docs/product/remote-daemons.md` says such controls are not offered, instead of that they show with the default's
      meaning.
- [ ] Unit tests pin the first two criteria.
