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
- [ ] A failure the app has no words for (a daemon's `internal_error`, or a code newer than the app) shows in its error
      alert (titled "Unexpected error", with the guidance to report it and a Report issue button that opens the Issue
      page, or the remedy for a full disk or a denied access), in a dialog's failure alert, in a pane that failed to
      load and in the viewer as the generic sentence, with the daemon's English text last on a line of its own in an
      alert and behind Error details on a pane or a form; a standing notice nesting such a failure says it generically
      on the banner's line, and a lone one offers Details, whose entry shows the English text once as a details line.
- [ ] On a device, a tap on a line's leading marks (a list item's bullet or number or the space after it, a task's box,
      a nested item's indentation, a quote's mark inside an item) puts the caret at the start of that line's text, also
      when the caret is already there, in the composer of the message view and of the conversation view.
- [ ] The Connectors tab on screen, against the Demo and against a 0.2.1 daemon: each connector's and each plugin MCP
      server's status badge and tool count, and the details sheet the badge opens (Test connection and its result, the
      agents whose own server takes the place, missing variables, an expired sign-in's reason, an address changed
      included); the From plugins group's switch, Configure and Plugin rules, and Cancel and Sign out of a server's
      sign-in; the plugin server editor saving, holding Save with Reload when the server changed elsewhere; an agent's
      `update_plugin_server` request with its sentence and rows; the library listed again on returning to the
      foreground; each tab's own Add. All of it at an accessibility text size and with VoiceOver too.
- [ ] Import against a 0.2.1 daemon: a GitHub repository holding several skills lists them, and the skills ticked are
      imported with one notice of how many; a repository that is also a marketplace says so, and its Add marketplace
      opens that sheet with the source filled in; a source that is one package is imported at once. Against a 0.2.0
      daemon, a folder is imported in one step, the field saying only a folder or a zip archive. With VoiceOver, the
      list says how many skills were found with focus on Select all, and each note is said as it shows.
