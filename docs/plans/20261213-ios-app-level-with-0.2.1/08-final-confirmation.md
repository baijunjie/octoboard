# Final confirmation

> Goal: confirm on real daemons and on screen what the milestones could only build and unit-test.
> Completion criteria: every item below has been checked in the Simulator or on a device, and any defect found has been
> fixed.

- [ ] The app connects to a released 0.2.1 daemon and to a generation 7 daemon older than it (0.2.0-beta.2 to 0.2.0),
      and a daemon of generation 6 or 8 is refused with the generation mismatch.
- [ ] The Rules sheet against such a daemon: a rule of chosen consoles saves and lists every console it names; a rule
      naming a deleted console shows it ticked as Deleted console until unticked; Save is held with "Choose at least one
      console." while none is ticked; a rule saved elsewhere naming several consoles is kept as it is when another rule
      is edited.
- [ ] Switch, Handoff and the switch and handoff requests offer a used-up account with its used-up note beside it, and
      a 0.2.0 or later daemon takes the move; a 0.2.0-beta.2 to 0.2.0-beta.4 daemon, which still refuses it, has its
      refusal (`account_quota_exhausted`) name the limit reached and when it resets in the language shown, as the
      desktop's does.
