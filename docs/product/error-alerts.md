# Error alerts

Where a failure, a warning or a note is shown follows from how it arises, not from the screen it arises on; the routing
is `docs/standards/ui.md`, "Where an error is shown". The sections below describe each presentation: the error alert
(see "The error alert"), a failure under a field ("Errors under a field"), the failure modal ("The failure modal"), a
failure on the screen ("Failures shown on the screen"), a warning about a choice being made ("Warnings about a choice
being made") and a mark at a point ("Failures, warnings and notes marked at their point").

A destructive confirmation is not a failure: it is a warning modal, the warning icon in its header and what it does as
its body text (see "What an open dialog, menu or popover covers" in `docs/product/window-layout.md`).

A failure under a field, on the screen or as a mark never opens an error alert: each is that failure's only
presentation, with these exceptions:

- A check for updates the user pressed that does not finish opens an error alert and still leaves the Version row's
  warning mark in Settings' Updates section (see "The Version row" in `docs/product/update-settings.md`).
- An account's sharing change, a long-running change that its own switch retries, that ends unfinished opens an error
  alert in the window that asked for it, and still leaves the warning mark at the switch as its lasting state, the
  alert alone speaking it there; the same change seen ending unfinished from another window, or found so later, is the
  mark alone (see "Sharing the default configuration" in `docs/product/agent-accounts.md`).
- The directory browser's alert for the listing made as it opens stays as it is when a navigation the user then starts
  — **Go**, or its **Try again** — fails: that failure opens an error alert (see "Browsing directories" in
  `docs/product/projects.md`).

A notice about a message of a session's composer queue that came back to its row (`queue: "back"`), and a Send now
refused with its message so marked, open no error alert: the message's row and the queue entry are their presentation
(see "Messages that come back" and "The queue line" in `docs/product/composer-queue.md`).

Errors never use timed toasts or a failure line inside the dialog that started the operation. Notices that are not
errors use toasts (see `docs/product/toasts.md`), except a notice to acknowledge (see "Notices to acknowledge" below)
and a standing notice, which is shown in the banner over its session's conversation view for as long as it holds (see
`docs/product/standing-session-notices.md`). Background states that are not reported as errors, such as the
daemon's reconnecting banner, keep their own status and recovery presentation (see "Losing the daemon connection" in
`docs/product/application-lifecycle.md`).

## Errors under a field

What is wrong with one field is said under that field, and the field is marked invalid; for a field made of an agent
picker joined to an account picker, under the pair. Assistive technology hears it as the field's description where
focus lands, and it is announced as it appears.

**The form's own validation** — what is checked the moment the user submits, such as a required field left blank —
never marks a field before the user has tried to submit: the message appears on the first attempt — which sends
nothing while any field is still wanting — and from then on follows what is typed, so it goes as soon as the field is
corrected and comes back if the field is emptied again.

**What the form finds out on its own about a field's value** is said as soon as it is known, without waiting for a
submit, and goes when the value changes or stops being wrong; the submit button is disabled meanwhile:

- a lookup the form makes that finds the value wrong: a project directory that does not exist or is not a directory
  (see "Associating a project" in `docs/product/projects.md`), or a conversation ID no account holds (see "Finding the
  conversation" in `docs/product/resuming-a-conversation-by-its-session-id.md`). A lookup that could not be made says nothing about the value and is a
  compact alert instead (see "Failures shown on the screen" below);
- an account the field holds that cannot be used: turned off, not logged in or having its sharing changed, in the
  session, handoff and session request dialogs (see
  the **Agent** field in "The session dialog" in `docs/product/opening-sessions.md`, "Handing off from the window" in
  `docs/product/handing-off-sessions.md` and "The user's approval of an owner's switch" in
  `docs/product/switching-session-accounts.md`), and, in a switch request, an account asked for that no longer exists
  or that the session is on already;
- a search query read as a regular expression, or a pattern of the file mask, that the daemon refuses as Find in files
  searches (see "What the modal says" in `docs/product/finding-in-files.md`).

Once a submit has passed the form's own validation, anything that goes wrong afterwards is a failure of the operation
and opens the error alert, with the form left open and its values intact. This includes a refusal by the daemon about
a single field's value, such as an account directory another account of the agent already uses (see "Adding, editing
and removing an account" in `docs/product/agent-accounts.md`) or a conversation the session dialog cannot resume (see
`docs/product/resuming-a-conversation-by-its-session-id.md`). One daemon refusal of a field's value stands under the
field instead, the value kept: that of a pasted callback address that is not
on a loopback host or is not the sign-in's (see "Pasting the callback address" in
`docs/product/completing-sign-ins-from-another-computer.md`); a refusal there saying the sign-in can no longer go on
still opens the error alert. The other exception is a field that was changed elsewhere:
it shows the current value instead, both while the form is open and after a save refused because of that change, the
user's other edits staying (see "A form while its record changes elsewhere" in `docs/product/concurrent-edits.md`).

## The error alert

The error alert uses the standard danger icon and a danger acknowledgement button. It appears above any open dialog and
takes keyboard focus. That includes a dialog opening in the same moment, even one that another dialog opens as it
mounts — **View in Settings** opening Settings, which opens the account settings dialog, or an alert's **Add agent**
opening Settings with the Add agent dialog in front — and a question the user did not ask for that comes up in the same
moment (see "Where a question the user did not ask for stands among other dialogs" in `docs/product/dialogs.md`). A
dialog that opens later, while the alert is up, goes on top of it and takes keyboard focus; the alert waits under it,
out of reach, and closing that dialog puts focus back in the alert, still waiting for its acknowledgement. It
identifies the failure and preserves available details. Its title says in plain words what
failed — "Could not start the session", "Could not export the configuration" — and names no session, account or other
subject (see "What an open dialog, menu or popover covers" in `docs/product/window-layout.md`). Every alert raised by a
user's action, and every one a daemon broadcast raises, has such a title: the action's — "Could not save the
setting", "Could not hand off the session", "Could not switch branches", "Could not copy the session ID", or, for a
session's **Resume**, "Could not reopen the session" when it is archived and "Could not resume the session" otherwise —
or the daemon code's own, as "Branches and worktrees not removed" (`session_branches_not_removed`) and "Branches and
worktrees left in place" (`project_branches_not_determined`) are. A daemon code's own title wins over the action's
wherever the failure carries a code that has one — for an alert a daemon broadcast raises and for the failure of any
action — with one exception: a dialog's answer that fails takes that dialog's failure title for its action, whatever
code the failure carries. That covers a form dialog's submit or a confirmation's confirm that fails while the dialog
waits on it, the dialog staying open under the alert, and two answers whose failure usually comes once their dialog
has closed: a trust dialog go-ahead (see "The trust dialog" in `docs/product/folder-trust.md`) and an approval or a
refusal of another session's request (see "The confirmation dialog" in `docs/product/session-requests.md`). A go-ahead
whose answer went through, and only carrying Grok Build's trust entry into the user's store failed
(`trust_not_carried_over`), is not a failed answer: it keeps that code's own title, "Trust not carried over". The
handoff dialog has one more exception: a handoff that fails once the receiving session is running (`handoff_move_failed`,
`handoff_archive_failed`) is no failed try, so its alert keeps the code's own title, "Could not finish the handoff",
instead of the dialog's. Anything else a dialog hands on as it closes, such as a change of model, fails as any other
action does.
A failure of the application's own lifecycle has its own title too — "The daemon exited unexpectedly", "Could not
quit", "Could not restart" (see "Starting up", "Quitting" and "Restarting" in `docs/product/application-lifecycle.md`). Only a failure nothing titles — an error nothing caught — is titled
"Unexpected error" when it is unexpected, and "Error" when its cause is a known one. A title of its own does not change
how a failure is classified: the daemon exiting, and a quit or a restart that did not happen, are still unexpected
failures (see "Recovery and unexpected errors" below). When the failure is
about a session, the first line of its body, labelled Session, holds only the session's displayed name. A separate line
below it identifies its location, labelled Project for a project session or Workspace for a hub session. The session
name and a known location's name are inline name chips. If the session's project or workspace record is missing, the
location line says Unknown in the interface language, without inventing a name or exposing its ID. Both lines show the
session and its project or workspace as they are while the alert is on screen, so a rename made after the failure shows
in the alert; a session deleted while its alert is on screen keeps the lines the alert last showed. A session whose
record is already gone when its alert appears, as after a failed launch, is named by the name the failure carried, with
no location line; with no such name either, the alert has neither line. A handoff that fails once the receiving session
is running (`handoff_move_failed`, `handoff_archive_failed`) has neither line: its message names the receiving session
and refers to the original session by its role, the two usually sharing a name. The
rest of the body is in Octoboard's own words — what happened, the next step, any further explanation — and holds no raw
text: that is only under the collapsed **Error details** disclosure at the body's end (see "Names and diagnostic
details" below). The one exception is text a failure hands back for the user to keep or send again, such as the
draft a `draft_discarded` notice carries or the message a `message_cleared_after_cancel`, `message_given_back_unsent`, `message_dropped_at_cancel`, `message_maybe_dropped_at_cancel`, `message_not_taken` or `message_not_delivered` notice carries: it is shown in a block of its own after the explanation and the next step, and before
the disclosure (see "Names and diagnostic details" below). The body's opening sentence (after any session and location lines) is optional: it is there only for
what the title leaves unexplained, such as a cause or what the failure left as it was, and never says the title again in
other words; when the title says it all, the body starts with the next step. It has one acknowledgement button, and a
close button (×) at its top trailing corner, which acknowledges it exactly as that button does: pressing either is a
deliberate dismissal. Escape and a click outside never dismiss it, being too easily set off by accident, and it never
dismisses itself. Its footer holds at most two buttons: where both **Report issue** and a recovery action are offered
— only an alert's own recovery action, such as **Restart** on the alert that the daemon exited, ever comes with
**Report issue** (see "Recovery and unexpected errors" below) — the acknowledgement button is left out, the close
button stands for it, and the recovery action takes its place as the footer's primary button, in the accent colour.
Acknowledgement does not retry the failed operation. The originating dialog remains available for correcting inputs or retrying unless that operation's own
contract closes it, or a recovery action navigates Settings and closes its account or agent forms (see "Opening and
closing Settings" in `docs/product/settings.md`).

Errors are queued and normally shown one at a time in arrival order. An identical failure already waiting for
acknowledgement is not queued again: its title (where the alert was given one as fixed text), message, affected
session, original diagnostic message, recovery category and available daemon code and parameters must all match. Two
copies of different things that fail, such as a path and a session ID, are therefore both shown. Pending errors
survive changes between the application's screens until acknowledged. They are shown over whichever screen the window
is on, so an error nothing caught, or an Issue page that could not be opened, still raises one over the screens for a
daemon that could not start, for a daemon of another version, for an address that does not open the daemon, for a UI
that failed and for no daemon address or key being known, which raise none of their own.

When the last pending alert is acknowledged and keyboard focus has nowhere to return to — the control that had it is
gone, as when a dialog closed before the alert appeared, or the dialog under the alert never had it, as when the alert
came in the same moment a press without a pointer opened that dialog — focus goes into the dialog still open, if any,
where that dialog's own opening focus goes: the control it opens on — a text field, a button, a tab or a switch — or,
for a dialog that opens on itself, the dialog. Settings opens on its selected section's tab, the account settings dialog
opened by **View in Settings** on its sharing switch, and the project filter's popover, which counts as such a dialog,
on its search field; form dialogs and confirmations are in "Where keyboard focus starts in a form dialog" and "Where
keyboard focus starts in a confirmation" in `docs/product/dialogs.md`.
Otherwise it goes to the selected session's conversation view. With no session selected, or no workspace at all, neither the
conversation view's empty panel nor the welcome screen takes it, as neither takes focus while it is on nothing (see "With no
session selected" in `docs/product/conversation-view-with-no-session-selected.md` and "Keyboard focus" in
`docs/product/welcome-screen.md`): it goes to the sidebar instead, else, when the sidebar is not shown or has no control
to take it, to the rail. Each region lands focus where `F6` would (see "Moving focus between regions with F6" in
`docs/product/moving-focus-between-regions.md`).

The error alert announces the failure it shows; nothing else announces that failure again.

A failure the daemon answers with carries a code, which the window words the failure by. A code raised whichever agent
the failure concerns is a plain name, such as `unknown_account`; a code only one agent's provider raises is named
`provider.<agent>.<code>`, such as `provider.grok.home_not_initialized` or `provider.codex.login_busy`, and is worded in
that agent's own terms. Where such a code has a remedy of its own, that remedy is the failure's next step wherever a
failure's remedy is shown — an error alert, a failure alert in a dialog or a pane, a mark's popover, a submenu item's
status, a scheduled task run's details — once, and it is filled with the values the failure came with (a path, a
version), drawn as references as in the failure's message. A request for something the agent's provider does not offer is refused with
`provider_unsupported`, naming the agent and the operation — `sign_in` (logging an account in from Octoboard), `kick`
(starting a usage window), `reset_credit` (redeeming a usage limit reset), `config_sharing` (sharing the default
account's configuration), `cli_update` (updating the agent's CLI), `mcp_sign_in` (signing an account in to or out of
an MCP server), `owned_accounts` (an account beyond the default one), `interactions` (answering the agent's prompts
outside its conversation view), `message_images` (images attached to a message, or an image pasted or dropped into its
conversation view), `slash_commands` (slash commands sent as commands), `mcp_inventory` (listing an account's connectors and
MCP servers) or `native_app` (a desktop application to open a conversation in). The window does not offer such an action for such an agent; where the refusal is shown
anyway, its sentence says what the agent does not offer, with no remedy and no request to report an issue.

## The failure modal

A state in which a dialog's action cannot succeed is prevented where it can be — an entry that would open such a
dialog is disabled, as New session is while no agent can be picked. When that state comes about while the dialog is
open, so that it can no longer do what it was opened for, the dialog does not close itself, and no error alert opens
over it: **the dialog turns into a failure modal** in place, in the error alert's form. Its content is replaced by the
standard danger icon in its header, a title naming the failure, the explanation as sentences in its body (with names
as chips, as in "Names and diagnostic details" below) and any raw text behind **Error details**, and a single
acknowledgement button: nothing to submit or retry, no remedy button and no request to report an issue. As in the
error alert, a close button (×) at its top trailing corner acknowledges it exactly as that button does; Escape and a
press outside do not dismiss it. Acknowledging it closes the dialog, and what the dialog would have done is not done. It is announced as an alert dialog, with its explanation. It stays as it was when it appeared
until it is acknowledged, even if the state that caused it passes.

**Keyboard focus in a failure modal** starts on its acknowledgement button, however the dialog was opened — by the
mouse, the keyboard, or a press without a pointer such as one from assistive technology — whether the dialog opens
already as a failure modal or turns into one while open. When it turns into one while open, the acknowledgement button
shows its focus ring only when the last input was a key (see "The focus ring after a focus move the window makes on its
own" in `docs/product/moving-focus-between-regions.md`). The failure modal of a question the user did not ask for, and
that of the confirmation of a merge after **Pull current branch** (see "Where keyboard focus starts in a confirmation"
in `docs/product/dialogs.md`), starts with focus on the dialog itself instead, so an Enter typed elsewhere does nothing:
as it opens already failed, as it turns failed while open, and as it moves on to another waiting question that has
failed too. Where focus is already on such a dialog as it turns into a failure modal, focus leaves the dialog and comes
back to it, so the dialog takes focus anew under its failure.

When acknowledging a failure modal leaves keyboard focus with nowhere to return to — the control that opened the dialog
gone with what the dialog was about, as a hub session's focus mode, with its **New session**, goes when that hub
session is archived — focus goes where it goes when the last error alert is acknowledged with nowhere to return to (see
"The error alert" above). Where focus has a control to return to, it goes back there.

| Dialog | Title | Why |
|---|---|---|
| The session dialog | That a session cannot be opened | No agent can be picked any more, or the hub session it was opened to report to is archived or gone (see "Opening a session" in `docs/product/sessions.md`) |
| The handoff dialog | That the session cannot be handed off | No agent other than the session's own can be picked any more (see "Handing off from the window" in `docs/product/handing-off-sessions.md`) |
| The confirmation of a request to switch a session's account | That the account cannot be switched | The session has been archived; acknowledging refuses the request (see "The user's approval of an owner's switch" in `docs/product/switching-session-accounts.md`) |
| The confirmation of a merge after Pull current branch | That the branch could not be pulled | The merge met conflicts and was aborted, so nothing changed (see "Confirming a merge" in `docs/product/project-git-actions.md`) |

## Failures shown on the screen

A failure that is the state of what a screen shows is shown there, in one of two shapes, chosen by whether anything
else is shown with it. Either way, what is on screen is a heading or title saying what happened and, under it, at most
two sentences in Octoboard's own words: why, where that is known, rather than the heading said again, and the one main
thing to do about it. Everything else is the failure's **details**, holding, in this order, any further explanation in
Octoboard's words (a reason per cause, each cause's own fix, further guidance), then the text that was not written for
the reader: a message passed through from the system, Git or an agent, a diagnostic block, raw entries. A compact alert
keeps its details behind **Details**, a button that opens a popover, whose content scrolls within itself, and is then a
stop for the keyboard, where the window is too short for it; an empty-state failure shows them on the page,
under its sentences (both shapes are below). Such text is never shown anywhere else on the screen, and the two
sentences are never among the details. A failure with nothing beyond its two sentences has no details: no Details
button, and nothing under its sentences. Nothing about the failure stands beside it as loose text.

**A failure Octoboard has no message of its own for**, whose only words are the system's raw text, opens with a
sentence of Octoboard's saying what that text shows it to be: "The disk is full.", "Access was denied." or "The
connection failed." where the text names one of those causes; "The operation could not be completed." for any other
failure Octoboard can still tell the user how to act on; and "Something unexpected went wrong." only for one that is
unexpected (see "Recovery and unexpected errors" below). The raw text is among its details. This holds wherever such a
failure is shown — on the screen, in a mark's popover, and in an error alert, where the raw text is under **Error
details**.

**An empty-state failure** stands in place of a whole subject that could not be loaded — a page, pane, panel or list
with nothing else to show. It takes the shape of the empty state's full panel (see "The full panel" in
`docs/product/empty-states.md`): a red circled `!` as its glyph, a heading saying what could not be loaded, at most two
sentences under it, then its details, where there are any, and in its centred row **Try again** as the primary button,
where the subject can be read again. The details — further explanation in Octoboard's words, then the raw text, as above
— sit on a surface of their own under the sentences, outlined in the separator colour, their text aligned to the reading
edge rather than centred. Each raw-text block follows the scrolling, height and copying rules in "Names and diagnostic
details" below. There is no mark beside the heading and no **Details** button. Where the panel fills a pane, a panel or
a dialog's body and is taller than it, it scrolls in its place (see "Scrolling a surface from the keyboard" in
`docs/product/scrolling-surfaces.md`). The screens for a daemon that could not start, for a daemon of another version,
for an address that does not open the daemon and for a UI that failed take this shape too, their row holding the recovery, where there is one, and **Report issue**
(see "The window chrome and the content panel" in `docs/product/window-layout.md`).

**A compact alert** is a component-level error shown among other content — one that blocks what the user is doing,
or one a component cannot do its job without: in a form dialog, a settings section or a popover, or above
content still shown. It is red, with the danger glyph. It always has a title, with its sentences under it, and at its
trailing end its buttons, in the alert's own colour: **Details**, where there is more to show, then the link its remedy
offers, where it has one (**Download Git** for a missing Git, see "Recovery and unexpected errors" below), then the
recovery action, where there is one — usually **Try again**, or the action that fixes it. In an alert too narrow to hold
them beside its text the buttons go under it, and onto lines of their own where they do not fit side by side. It is used even where the
error can be located: a failed lookup a form makes on its own stops the form from going on, so it shows its alert
directly under the field it is about, which it describes to assistive technology, and the Git mode's uncommitted
changes that could not be listed leave the change list without them, so their alert stands at the top of that list.

A failure shown in either shape opens no error alert. It is announced to assistive technology once, as it appears — its
heading or title and its first sentence, never what to do about it, its details or its actions — when it appears after
the view was drawn; the same failure already there when the view opens is not announced. A retry that fails again in the
same words is announced again. Unlike the others, the Git mode's alert for uncommitted changes that could not be listed
does not announce itself: the view's status region speaks its title once instead, when it appears after the view was
drawn.

The places with an empty-state failure:

- the project pane: its code that could not be loaded, the project's directory that could not be listed, and a file
  name search that failed (see `docs/product/project-pane.md`);
- Find in files: a search that failed, in the result list's place (see "What the modal says" in
  `docs/product/finding-in-files.md`);
- the Git mode: the repository that could not be read or Git review being unavailable, the branches when none has been
  listed yet, and the change list when nothing is listed and the one part of it that failed left it empty (see
  `docs/product/project-pane-git-mode.md` and "What the list says instead" in
  `docs/product/project-pane-git-change-list.md`);
- the file viewer: a file or change that cannot be opened, a file still in conflict whose content cannot be read,
  and an image that cannot be decoded (see "Notices and stand-ins" in `docs/product/file-viewer.md`). The viewer's
  failure notices about content it still shows are marks, and open no error alert either;
- an archived session's history that could not be loaded (see "Loading, empty, unavailable and
  failed" in `docs/product/session-history.md`);
- the report panel's pages that could not be listed while it has no page to show (see "Paging through the history" in
  `docs/product/report-panel.md`);
- the Processes panel's list when its first reading failed (see "Loading, refreshing and failures" in
  `docs/product/processes-panel.md`);
- the screens for a daemon that could not start, for a daemon of another version, for an address that does not open
  the daemon and for a UI that failed, each the whole page, its heading the page's top-level heading and its raw text — for a daemon of another version, the two
  versions — on the details surface, with **Report issue** after the recovery or, with none, as the one action (see "The window chrome and the content panel" in `docs/product/window-layout.md`). Unlike the
  others, each is announced as the page opens, although it is there from the start.

The places with a compact alert:

- the Git mode's uncommitted changes that could not be listed while other changes still show, at the top of the change
  list, with **Try again** (see "What the list says instead" in `docs/product/project-pane-git-change-list.md`);
- the directory browser's listing made as it opens, when it fails; a navigation the user then starts that fails, its
  **Try again** included, opens the error alert instead (see "Browsing directories" in `docs/product/projects.md`);
- Settings' Permissions section when the grants could not be read (see "Permissions" in `docs/product/settings.md`);
- an account's connectors and MCP servers that could not be read, in place of them in the account's Connectors and MCP
  dialog, with **Try again** where reading again can help (see "The Connectors and MCP dialog" in
  `docs/product/account-mcp-servers-and-connectors.md`);
- a configuration import's settings, or its agent account settings, that could not be applied, in the
  import's result (see "The import result" in `docs/product/configuration-import-progress-and-result.md`);
- the lookups forms make on their own that stop the form from going on, directly under the field they are about,
  which they describe to assistive technology: a project folder's detection that could not be made, and a
  repository's check, with **Try again** (see "Associating a project" in `docs/product/projects.md`), and the session dialog's Session ID
  lookup that failed, or that found the conversation held by a session elsewhere or by an agent or account no longer
  offered (see "Finding the conversation" in `docs/product/resuming-a-conversation-by-its-session-id.md`), and the
  remove-account confirmation's check of whether the account directory can be moved to the Trash, under its option,
  with **Try again** (see "Checking the directory when the option is ticked" in
  `docs/product/removing-accounts.md`). A lookup that finds the field's value wrong is that field's error instead
  (see "Errors under a field" above). A model list that is not to be had leaves the dialog usable, so it is a warning
  mark after the Model field's label instead (see "Failures, warnings and notes marked at their point" below);
- a reason a dialog cannot go on that lies outside its fields, at the top of its body: in the confirmation of a
  request to switch a session's account or to hand a session off, what holds the session itself, whatever is chosen
  (see "The user's approval of an owner's switch" in `docs/product/switching-session-accounts.md` and "The user's
  approval of an owner's handoff" in `docs/product/handing-off-sessions.md`).

Three failures that leave their component doing its job are an **amber warning alert** above or in place of what they
concern, with a title, one sentence (the rail's Processes popover puts why ahead of it where Octoboard has words for
the failure), **Details** where there is more to show and no other button, announced once as it appears:

- the Processes panel's list that could not be refreshed while the last one still shows, above it (see "Loading,
  refreshing and failures" in `docs/product/processes-panel.md`);
- the counts of the rail's Processes popover that could not be refreshed while the last ones still show, above its groups
  (see "Keeping the count current" in `docs/product/processes-on-the-rail.md`);
- the project processes that could not be listed in the confirmation of removing a project or deleting a workspace, in
  their section (see "The project's processes" in `docs/product/removing-projects.md`).

Any other failure, and every warning and note — one that leaves its component doing its job, such as a failure of one
part of a pane that still shows the rest — is neither, except a warning about a choice being made (see "Warnings about a
choice being made" below): it is a mark at the point it concerns, a row, a name, a control, a field, a checkbox, a
setting, one section's heading, a page's heading or a pane's or view's title (the listing or the file it names, while
its content is still shown), or a line naming what it is about (see "Failures, warnings and notes marked at their
point" below).

## Warnings about a choice being made

An option in a dialog that, once selected, makes what the dialog does riskier has its consequence said by a **warning
alert** directly under the option, shown only while the option is selected and gone as soon as it is cleared, so it is
read before the dialog's action is taken. It is amber, with the warning glyph: a title stating the risk, under it one
sentence saying why, then the one thing to do about it. It has no buttons and no **Details**. The option's own note
says what selecting it does and follows its state, so it does not repeat the alert.

While it is shown the alert is part of the option's description to assistive technology, read after the option's note.
It is announced once as it appears — its title and its sentence, never what to do about it — held back until the
option's new state has been spoken.

The places with such a warning:

- the export dialog's **Include full project paths** checkbox, saying that the file contains project paths (see "The
  export dialog" in `docs/product/configuration-export-and-import-dialogs.md`);
- the trust dialog's choice to trust every project under a folder, saying that projects added there later will be
  trusted too (see "The trust dialog" in `docs/product/folder-trust.md`).

**An option that cannot be carried out**, as a check the dialog makes when it is selected finds, has the reason said by
a warning alert directly under it in the same way, shown only while the option is selected, and the dialog's confirm
button is disabled meanwhile. Its title is the cause alone, with no sentence of what to do; it has no buttons and no
**Details**. It is part of the option's description to assistive technology and is announced as it appears, held back
until the option's new state has been spoken. The one place with such a warning is the remove-account confirmation's
option to move the account directory to the Trash (see "Checking the directory when the option is ticked" in
`docs/product/removing-accounts.md`).

## Failures, warnings and notes marked at their point

A warning, a note, or a failure that leaves its component doing its job, and that belongs to one point — one item of a
list, one table cell, a field, a checkbox, a setting, one section's heading, a page's heading or a pane's or view's
title, a line naming what it is about, or one spot in a rendered document — does not turn that row, part or sentence
into a message. It shows a small **mark** at that point: right after the item's name, or in the status column where
the item has one; right after a section's heading, a page's heading or a pane's or view's title; at the end of the
line it qualifies; for a field, right after the field's label when it is about the whole field (the list of options it
could not read), and inside the field, at its trailing end before its Clear button, when it is about the value the
field holds; right after a checkbox's label, outside it, on its line; in a setting's row, beside its control — before
a button, after a switch; inline with the text in a document, where it takes the text's size.

**Several at one point are one mark**, never marks side by side: its name covers them all, and its popover says each in
a paragraph of its own. A failure and a warning at one point are one mark in the failure's tone.

A failure's mark is a red circled `!`, a warning's an amber warning
triangle, and a note's, which only informs, an accent-coloured circled `i`. Nothing about it is written beside the mark
as loose text. The mark is a button with an accessible name saying what it is about, and it has no tooltip: what it has
to say opens from it in one **popover**, the only floating thing it shows. The popover holds what happened, the one main
thing to do about it, any further explanation, then any raw text (see "Failures shown on the screen" above), and, where
the failure can be retried from there, **Try again** at its trailing end, with the link its remedy offers, where it has
one, before it (**Download Git** for a missing Git, see "Recovery and unexpected errors" below). A reason that is one short line and has
nothing more to it (an image or a formula in a document that could not be shown) is that popover with the one line in
it. A popover taller than the room beside its mark scrolls its content within itself, with **Try again** kept in view
under it, and the scrolling content is then a stop for the keyboard, so it can be scrolled from there.

The popover opens by the input the device has:

- **Resting the mouse on the mark** for 250 ms opens it **without moving keyboard focus**, so the terminal or a text
  field keeps receiving keystrokes; a pointer that only crosses the mark opens nothing, and touch and pen never open
  it this way. It stays while the mouse is on the mark or inside the popover, and goes 150 ms after the mouse has left
  both; the popover's buttons and text are reached by moving the mouse into it, and its text can be selected by
  dragging with the mouse and copied, in a popover over a dialog too. A press outside closes it, and so does
  **Escape**, which then goes no further (it reaches neither a terminal nor a drawer or floating pane under it) —
  except while keyboard focus is in a terminal (the agent's or a shell's) or in a text field holding text, or while an
  input method is composing, where the key stays with them and the popover stays open.
- **A mouse click on the mark opens nothing**: where there is a mouse there is the hover, and the popover is its.
- **A tap** (touch or pen), **assistive technology** and **Enter or Space** open it with keyboard focus inside, so Try
  again and the raw text can be reached. Escape, a press outside or another press of the mark closes it, and keyboard
  focus goes back where it was when the popover opened; where that would be the mark on a section's heading, the
  heading takes it. A tap on a popover the mouse opened turns it into this form.

After the popover is closed in any way but the mouse leaving — Escape, a press, Try again — a mouse still resting on
the mark does not open it again until it has left the mark and come back.

The places with an error mark:

- a folder in the Files tree that could not be listed, after its name (see "Rows and the keyboard" in
  `docs/product/project-pane.md`);
- a project's branch badge whose last check failed, where the mark stands in for the badge's branch glyph, and is a
  tab stop of its own on the sidebar row and in focus mode's header; Git's own message is the last thing in its
  popover and in no tooltip or name, except for a check that found no `git`, whose popover shows no raw text and ends
  with **Download Git** then **Try again** (see "The branch badge" in `docs/product/project-git-status.md`);
- an account whose quota could not be read, in Settings and the rail's quota panel (see "Quota states" in
  `docs/product/account-quotas.md`);
- in the Git mode, the committed part of the change list that could not be read — the branch not compared, or its
  commits not listed — on the Committed heading, and a list of branches that could not be read again, ending the
  branch selector's row (see "What the list says instead" in `docs/product/project-pane-git-change-list.md` and "The
  branch selector" in `docs/product/project-pane-git-mode.md`);
- the handoff dialog's check of the branches a session is responsible for that failed, right after the **Moves to the
  new session** heading, with **Try again** where trying again can help; a retry that fails again is announced again
  (see "Handing off from the window" in `docs/product/handing-off-sessions.md`).

The places with a warning mark:

- a workspace or project of a configuration import whose account references fall back to a default account, after its
  name, in the review and in the result, and a project of the review not found on the machine running Octoboard,
  after its name — one mark saying both when the project has fallbacks too (see "Workspaces and projects in the review"
  and "Account fallbacks" in `docs/product/configuration-export-and-import-dialogs.md`);
- an account of a configuration import's review that cannot be created as the file has it — its directory in use, or a
  name or directory the Add account form refuses — after its name (see "Agent accounts in the review" in
  `docs/product/configuration-export-and-import-dialogs.md`);
- a project removal's option to move the folder to the Trash, after its label, when what goes with the folder could
  not be looked up, with **Download Git** and **Try again** where that is because Git could not be found (see "With a
  project's folder moved to the Trash" in
  `docs/product/branch-and-worktree-cleanup.md`);
- the model list a session, project or workspace dialog could not read, after the Model field's label — in the workspace
  dialog, after the Model row's name — with no **Try again** (see "While the list is being fetched, and when there is
  none" in `docs/product/model-and-reasoning-effort.md`);
- the model families that could not be read for OpenCode's models for Claude agents, after the **Model family**
  heading, with **Try again** (see "Models for Claude agents in OpenCode" in `docs/product/per-agent-settings.md`);
- the Files tab's root listing that was cut short, after the pane's title, a folder of the tree whose listing was cut
  short, after its name, and a file name search that is incomplete, inside the search field (see "Rows and the
  keyboard" and "Filtering by file name" in `docs/product/project-pane.md`);
- a Find in files search that is incomplete, after its count (see "What the modal says" in
  `docs/product/finding-in-files.md`);
- in the Git mode: uncommitted changes of the change list that were cut short, and a worktree whose copy of the
  project's folder cannot be read, at the end of the Worktree line, one mark saying both when both hold (see
  "Uncommitted changes" and "What the list says instead" in `docs/product/project-pane-git-change-list.md`);
  committed changes that were cut short, on the Committed heading (see "What the list says instead" in
  `docs/product/project-pane-git-change-list.md`); and the base of the comparison on screen that no longer exists,
  right after its name in the Forked from line (see "A branch that goes away" in
  `docs/product/project-pane-git-change-list.md`);
- the report panel's pages that could not be listed while it shows a page, right after the panel's title (see "Paging
  through the history" in `docs/product/report-panel.md`);
- an account whose last sharing change did not finish, in the confirmation of another session's request that would
  run a session on it: right after the account in the question of a request to resume a conversation (see "The
  confirmation dialog" in `docs/product/requests-to-resume-a-conversation.md`), and inside the account picker of a
  request to switch a session's account or hand it off (see "The user's approval of an owner's switch" in
  `docs/product/switching-session-accounts.md` and "The user's approval of an owner's handoff" in
  `docs/product/handing-off-sessions.md`);
- the Version row of Settings' Updates section when the last check for updates did not finish, before **Check for
  updates** (see "The Version row" in `docs/product/update-settings.md`);
- an account's sharing change that did not finish, after its Share default configuration switch in the account's
  settings dialog (see "Sharing the default configuration" in `docs/product/agent-accounts.md`);
- an agent's Version row when the latest version of its CLI could not be looked up or its last update failed or did not
  finish, before **Update** — one mark saying both when both hold (see "The Version row" in
  `docs/product/agent-cli-updates.md`).

The file viewer's notices about content it still shows are marks of all three tones: failures, warnings — whose amber
warning says what has to be known before reading the content (a side of a change outside the project) — and notes.
They stand after the file's path in the header for the whole file or change, beside a side's heading in an image
change, and at the spot in a Markdown document: a diagram or a block formula at the start of its source, and a
project image or a formula inside a paragraph in the text, where the mark takes the text's size and is a tab stop in
the document like a link, and one inside a link is drawn right after the link rather than in it, so pressing it does
not follow the link (see "Notices and stand-ins" in `docs/product/file-viewer.md`).

A submenu's load status belongs to the item that opens it and uses a tooltip (see "Switching the local branch" in
`docs/product/project-git-actions.md`).

## Names and diagnostic details

An error that references a workspace, project, session, shell terminal or account by its record uses the current name
when that record is available. The name appears as an inline name chip. If the record is missing, the supplied ID
remains visible as a technical code chip; a report page, which has no display name, is identified by its ID. Names
supplied directly by the operation remain names, even when their text happens to match another record's ID. Agent
and product names referenced in the explanation use name chips too. Each name keeps its own text direction;
technical values keep left-to-right order. Accessible labels, system notifications and other text-only surfaces
retain usable plain wording with the same names or fallback IDs.

**Raw text is never part of a sentence.** A message passed through from the operating system, the daemon, Git or an
agent, a stack trace and raw entries never appear inside an alert's body, a failure's sentence on the screen, a mark's
name or the sentence in its popover or tooltip, or an accessible name; only the names and references the wording cites
on purpose — a path, a branch name, an address — appear inside it. Raw text is shown on its own, as selectable code: in
an error alert under **Error details**, in a compact alert behind **Details**, on an empty-state failure's details
surface, and in a mark's popover as the last thing in it. That includes known raw output from Git and agent commands,
also when it is the cause of a launch or trust-confirmation failure, an import failure, or a model or quota reading
failure. A launch or trust-confirmation failure whose cause Octoboard has no words for gives a generic cause in its
sentence — for a launch, the sentence of an uncatalogued failure (see "Failures shown on the screen" above); for a trust
confirmation, that something unexpected went wrong — and the cause's own text is the raw text. The output retains its
line breaks, indentation and left-to-right order without automatic wrapping. Every diagnostic block sits on a tinted
surface of its own rather than directly on what holds it, with whatever names it (the disclosure's trigger, a heading)
outside that surface. The whole surface, including its copy control, is at most 40% of the window's height. Long lines
scroll horizontally, and content beyond the available height scrolls vertically within the block. The scrolling text
is a region the keyboard can reach when it overflows, named by its disclosure or heading where there is one, and
otherwise "Error details". A submenu's failure tooltip may show a short diagnostic excerpt on its own line.

A diagnostic block opens at its top. The one exception is a failed push's (`git_push_failed`), whose reason comes last,
after whatever a hook wrote: it opens scrolled to its end, once, so after the reader scrolls, closing and reopening
**Error details** keeps their place. The output of a failed `git` command has its terminal escape sequences, such as
colors, removed, so neither the block nor its copy holds them.

On iOS the system alert for a failed push shows the title, recovery guidance and device name. When the push
has output, **Error details** opens a separate log that fills the sheet below the toolbar. Long output opens
at the last lines and short output starts at the top left. The reader can scroll in both directions and copy
the complete output. **Close** returns to the same alert. Reopening the log preserves the reading position.
Acknowledging the alert advances to the next failure, which starts with its own initial position.

Each block has a muted **Copy** icon button floating over its upper-right corner. It stays in view while either axis
scrolls, remains at the right in right-to-left layouts, and stays clear of a visible vertical scrollbar. Its opaque
backing matches the diagnostic surface, so text does not show through the control. Text starts with its normal
padding; the button reserves neither a header row nor a right-hand column. Extra horizontal scrolling room at the end
lets the tail of a line be brought clear of the button. It copies the complete original text, including line breaks,
indentation, and leading and trailing whitespace. It is available before the daemon connects too. A successful copy
and a failed copy follow "Copy buttons" in `docs/product/labels-and-tooltips.md`.

**Text handed back to keep or send again** — today the draft Octoboard cleared from a session's input box
(`draft_discarded`), a message of Octoboard's that the agent gave back at a cancel and Octoboard cleared, unsent,
and could not write again (`message_cleared_after_cancel`), a message the agent took through its own server or extension's channel and gave back without acting on it, and that Octoboard could not write again (`message_given_back_unsent`), a message the agent was holding for a turn and dropped when the turn was cancelled, and that Octoboard could not write again (`message_dropped_at_cancel`; for both, `docs/product/message-delivery.md`, "Messages held until a session can take them"), and what the input box held when Octoboard's message was sent together with it
(`message_sent_with_draft`; see "The draft and typing notices" in `docs/product/draft-preservation.md`) — is not raw text and
not part of a sentence either. In an error alert it is shown in the body, after the explanation and the next step and
outside Error details, under a label of its own that also names its scrolling region, in a block like a diagnostic
block: the same tinted surface, height limit, vertical scrolling and Copy button, which copies the complete original
text. Unlike a diagnostic, it keeps its own text direction, and its long lines wrap rather than scroll sideways; a copy
that fails says the text could not be copied rather than the error details. The alert's accessible description leaves the
block out, so assistive technology does not read it out with the explanation; the block is reached on its own, by its
label. Where the failure is shown as plain text, the text follows the message on a line of its own.

A reason Octoboard words itself remains part of the explanation; it is not turned into a diagnostic block simply because
it accompanies an error. Unrecognized daemon messages retain the daemon's own readable wording as their raw text, after
the sentence of an uncatalogued failure (see "Failures shown on the screen" above). These rules hold wherever the
failure is shown: in an error alert, where such output is under Error details, in a compact alert, where it is behind
Details, in an empty-state failure, where it is on the details surface, or in a mark's popover, where it comes last.

## Notices to acknowledge

**The danger tone is for what certainly failed or was lost.** A notice about a session that the user has to have read
before going on, but that tells of no certain failure or loss, is shown in the error alert in the warning tone instead,
and stays until the user dismisses it with its acknowledgement button or its close button. It is for a notice a toast
that closes after five seconds would lose, of one of these kinds:

- **Nothing failed**: one of two or three sentences with paths, saying, for instance, that the user's own settings,
  permission rules among them, are not in force for a launch.
- **The outcome is not known**: Octoboard judged it from what the agent reported or its screen showed, and may be
  mistaken, or the matter is still being tried.
- **Something was taken away and is handed back** whole, for the user to copy.

What follows from that:

- **Which notices**: those an agent's provider marks so, on the notice's own code, and these of Octoboard's own:

  | Notice | Why it is a warning |
  |---|---|
  | `message_sent_with_draft`, in every form | What the input box held is read off the screen, so the message may have gone in alone; a draft that was read is handed back |
  | `message_acceptance_unconfirmed` | The agent may have taken the message |
  | `submit_retry_failed` | The agent did not confirm sending the message, which may have been sent; the system's text for the failed key stays under **Error details** |
  | `message_maybe_dropped_at_cancel` | The message may have been carried out |
  | `message_not_sent` while its submit key is still to be pressed once more (`submit_retry: "once"`) | The message may yet be sent, or have been sent already |
  | `draft_discarded`, `cleared: "part"` included | The draft is handed back |

  Every other notice of a message that was not sent, delivered, taken or carried out, among them `message_not_sent`
  once nothing more is tried for it, keeps the danger tone, as do typing that was lost or blocked, messages dropped, a
  command not carried out, and a failed launch or account change. A request refused with one of the codes above
  (`message_acceptance_unconfirmed`) is drawn in the warning tone too. A notice that is not marked is an error alert or
  a toast, as its own section says. A standing notice is never shown here, even where its code is marked: it is shown
  in the banner over its session's conversation view (see `docs/product/standing-session-notices.md`). A window of an
  earlier build, which does not know a notice as standing, still shows a marked one here.
- **Its alert** is the error alert, with the same acknowledgement and close buttons and no dismissal by Escape, an
  outside press or time, but drawn as what it is: the warning icon in place of the danger one, and its
  acknowledgement button in the accent colour, not the danger one. It is titled "Session notice" unless the notice has a title of its own, names the
  session and where it is first, then says the notice's own sentence; a notice with a next step of its own says it
  after the sentence, and one that hands text back or carries the system's text shows them as an error alert does (see
  "Names and diagnostic details" above). It is never presented as unexpected, and offers no **Report issue**.
- **On iOS** the same rule tells the two apart, but the system alert has neither an icon nor a tone: a warning differs
  from a failure there by its title and wording alone.
- **Several of one launch are each shown**: each is queued as an alert of its own, in the order the daemon sent them,
  one shown at a time, none replacing another. Only an identical copy of one still waiting (the same session, notice
  and parameters) is not queued again, as for any alert.

## Recovery and unexpected errors

The alert distinguishes failures with a known user remedy from unexpected failures. Both use the danger presentation
and require acknowledgement; what is not certain to have failed is drawn as a warning (see "Notices to acknowledge"
above).

**An actionable failure** includes a specific next step alongside its reason, any raw text staying under Error
details. References to controls such as Retry, Browse and Unlock appear as inline references rather than quoted text.
For example:

- A full disk asks the user to free space on the disk used by Octoboard and the project, then retry.
- A failed read or write of Octoboard's own data gets a remedy worded for Octoboard's data folder rather than for a
  folder the user chose or the project's: for denied access, to check that the data folder is writable and its disk is
  available, and to grant Octoboard access in the system's privacy settings if needed, then retry; for a full disk, to
  free space on the disk holding the data folder, then retry; for any other cause (the file could not be opened, the
  system failed a read or write of it, or it was moved or deleted while Octoboard ran), to check that the data folder is
  writable, that its disk is available and mounted and that it has free space, and to restart Octoboard if the folder
  or its data file was moved or deleted while it ran, then retry. It is given in two cases:
  - **Octoboard's database could not be read or written** (`store_write_failed`), from any action, and also as the
    cause of a failed launch or of a failed handoff once the receiving session is running — the move of the place
    (`handoff_move_failed`) or the archiving of the original session (`handoff_archive_failed`): the alert, under the
    action's own title (the code's own, "Could not finish the handoff", for the two handoff codes), opens by saying
    that Octoboard could not read or write its own data,
    with SQLite's own text under Error details. The remedy follows the cause the daemon names, whatever the system's
    text says and whatever remedy the action would otherwise give: `disk_full` gets the full-disk remedy; `access` the
    access remedy; `other` and a cause the window does not know the remedy for any other cause.
  - **An action that writes only Octoboard's own data** fails for a recognized operating-system cause, denied access or
    a full disk: saving an application setting in Settings, saving an agent's settings (approvals, tags, Claude and
    Codex compatibility, the models another agent's agents run on, Claude Code's Simple shell commands), turning an
    account off or on, reordering accounts or agents, adding or removing an agent, removing a trusted folder, or
    renaming the default account. An action that involves a folder the user chose keeps the folder's remedy.
- A locked session asks the user to choose Unlock in that session's action menu, then retry.
- An invalid or unavailable path asks the user to correct it or browse to an existing, accessible location. A file or
  folder that File manager or Default application no longer finds, a folder a folder row's Terminal would start a
  shell in that is no longer there or is no longer a folder, a folder a terminal's path link names in the project
  that is gone when the click opens it on the host, or a file or folder one names there that is gone when the
  terminal's File manager shows it or its Default application opens it, instead says it may have been moved, renamed or
  deleted, and that one moved or renamed can be found in the project's files and tried again from there (see
  "A row's actions" in `docs/product/project-pane.md`, "Opened from the terminal" in `docs/product/file-viewer.md` and
  "File paths" in `docs/product/terminal-links.md`). A path link's file or folder gone from outside the project — a
  temporary directory or anywhere else on the machine the daemon runs on — gets no remedy: the alert's sentence already
  says it does not exist any more.
- A terminal's path link that a click refuses to open on the host, that the terminal's File manager refuses to show or
  that its Default application refuses to open, for a reason other than its being gone (see "File paths" in
  `docs/product/terminal-links.md`), gets a remedy by that reason:
  - **a relative path found in more than one of the places it is looked for**: find the one meant in the project's
    files and open it from there;
  - **something the system would run**: if it is meant to run, open it oneself from the file manager;
  - **inside a temporary directory, changeable by other users of the machine**: if it is trusted, open it oneself from
    the file manager;
  - **a read the operating system denies**: the remedy of a denied read (below);
  - **not a file or folder, could not be read for another reason, did not respond in time (the look at it was not
    answered within its time limit, or its place is still stalled from an earlier look), or any other reason or one
    the window does not know**: no remedy; the alert's sentence says it all, with the system's own text of a read that
    failed under Error details. Each is a known failure, the one that did not respond in time included, and none
    offers Report issue.
- A loopback address a remote window could not forward (see "Loopback addresses of the remote machine" in
  `docs/product/links-and-files-in-a-remote-window.md`), whether opened from a link or from a row of the Forwarded ports
  popover, is a known failure, titled as any link that could not be opened, whose sentence names the port and the
  daemon. Nothing listening on the port gets no remedy: the sentence says it all. An SSH server that does not allow
  forwarding gets one of its own, asking to allow TCP forwarding in that server's settings or to open the address on
  that computer. A connection that is down gets the connection remedy. Anything else — a port of this computer that
  could not be listened on, a remote port that did not answer in time — is unexpected and offers Report issue. None
  gives the address to open by hand: as written it leads to this computer. A forwarded address the browser then fails
  to open is reported as any link that does not open, the address it shows to open by hand being the forwarded one on
  this computer. Stopping a forward that fails is titled that the port could not be stopped.
- A file a remote window could not download and open (see "Files opened on this computer" in
  `docs/product/links-and-files-in-a-remote-window.md`) is titled that the file could not be downloaded, or, where all
  of it had arrived and no application opened it, that the downloaded file could not be opened. A file that is gone or
  that the daemon may not read gets the sentence and remedy a click on its path link gets (above); one that leads
  outside the project gets the sentence saying so and no remedy. A file a terminal's path link names outside the
  project is looked up again for each part copied, with the time limits of a click on it, and one not answered in time
  gets the sentence and the lack of a remedy such a click gets (above). A file that changed while it was copied, or whose copy came out short, says the file changed
  while it was read and asks to try again once whatever is writing to it has finished. A connection lost on the way
  gets the connection remedy. A copy this computer could not write gets the disk-space or the access remedy by the
  system's cause. A file this computer would run says so, naming it, and gets no remedy. A copy that arrived but that
  no application opened gets the default application's remedy. Each is a known failure; anything else is unexpected
  and offers Report issue.
- A read of the project's files that the operating system denies — Octoboard is not allowed to read the path, as when a
  shell terminal starts in a folder it may not read, when File manager or Default application is used on such a path, or
  when a terminal's path link is opened on the host or shown in the file manager — asks the user to check the path's
  permissions, and grant Octoboard access in the system's privacy settings if needed, then try again. It names no writable disk and
  no other folder to choose: nothing is written there, and there is no folder to pick instead.
- A folder a request is scoped to that cannot be read (`source_unavailable`) — the project's own directory, or its
  place in a worktree of its repository — is not something the user typed or picked, so its remedy asks for it to be
  put back rather than corrected, worded by the cause the daemon names. The alert's sentence says the folder cannot
  be read, naming its path; the daemon's reason is under Error details.
  - **missing**: it may have been moved, renamed or deleted, or be absent from the branch checked out there; restore
    it at that path, then try again. A daemon that names no cause gets this remedy too.
  - **link**: part of that path is a symbolic link, which Octoboard does not follow in a worktree; replace the link
    with a real folder, then try again.
  - **not a directory**: something other than a folder is at that path; put the folder back there, then try again.
  - **any other cause**, or one the window does not know: make sure the folder is still there and its disk is
    connected, then try again.
- An account name already in use asks for an unused name for that agent; an occupied destination asks for a different
  destination while preserving the existing folder.
- A request naming a workspace, project, shell terminal, report page or commit the daemon no longer has
  (`unknown_workspace`, `unknown_project`, `unknown_shell_terminal`, `unknown_page`, `unknown_commit`) — such as closing a
  shell terminal that is already gone — asks the user to refresh the affected view or select the current project or
  session again, then retry.
- A copy that fails (for a copy that falls back to the browser's selection copy, only when that fails too) is titled
  with what was not copied — "Could not copy the path", "Could not copy the selection", "Could not copy the session
  ID", "Could not copy the text the program sent" for a program's OSC 52 copy — and its body says the clipboard could
  not be written to. A failed clipboard read for the terminal's Paste is titled "Could not paste", and its body says
  the clipboard could not be read. The remedy depends on where it failed:
  - **a copy button, or a menu's copy of a path, a name or an ID** (and **Copy install command** in the server form's
    update notice): allow clipboard access if prompted, then copy again;
  - **the terminal's Copy, and a program's OSC 52 copy**: allow clipboard access if prompted, then copy again or use
    the terminal's keyboard copy shortcut;
  - **Copy in the file viewer's text menu**: allow clipboard access if prompted, then copy again or use the keyboard
    copy shortcut;
  - **the terminal's Paste**: allow clipboard access if prompted, then paste again or use the terminal's keyboard paste
    shortcut.
- A Quote refused as it was about to be written, though it was offered when its menu opened (see "What Quote writes"
  in `docs/product/terminal-copy-paste-and-selection.md`), is titled "Could not quote the selection", and its body says
  nothing was written to the input box, and why. The cause and its remedy:
  - **the session takes no input now** (from the conversation view's menu, this session; from the file viewer,
    Find in files preview or Report panel, no session ready for input): quote again once the session is ready for input;
  - **the program is not accepting pasted lines now**: quote again once the agent is back at its prompt.
- A failure of Git — Git could not read something (`git_failed`), or a clone, push or pull failed — asks the user to
  open the project's terminal from its action menu, resolve the Git error, including remote access or an unfinished Git
  operation, then retry. A branch switch that failed is local, so its remedy is the same without remote access: it
  names uncommitted changes or an unfinished Git operation instead. A file restore that failed names what can really
  refuse it, such as a file or folder in the way of a tracked file (a restore discards uncommitted changes by design).
  A restore refused because a Git operation is unfinished (`git_operation_in_progress`) has no remedy: its sentence
  already says to finish or abort the operation. None of these offers **Report issue**.
- The user's `git` that cannot be found (`binary_not_found` naming `git`; see "Where `git` is found" in
  `docs/product/project-git-status.md`) is worded on its own, wherever it is shown: its sentence says Git is not
  installed or not on `PATH`, and its remedy asks the user to install Git in the environment where sessions run and
  make sure it is on `PATH`, then try again. Where nothing is left to try again — a project removal that could not work
  out what went along with its folder (see "With a project's folder moved to the Trash" in
  `docs/product/branch-and-worktree-cleanup.md`) — the remedy leaves out trying again. It offers **Download Git** (see
  below) and no **Report issue**. Trying again after installing Git works without restarting Octoboard.
- A system application that would not open — the system terminal (`terminal_unavailable`), the file manager
  (`directory_unavailable`) or the default application (`path_open_failed`), whether from a project's action menu, the
  project pane's row menu, the file viewer or a terminal's path link — gets a remedy of its own that names only that
  application and asks the user to check that it is installed (for the default application, that one is set for that
  kind of file or folder) and can be opened, then retry. None points at an address or path, which the alert's body does
  not show. Only a link that fails to open in the browser says the displayed address can be opened manually.

Known domain failures, the causes the daemon names for some of them (such as why a session's conversation could not be
moved to another account, see "When a switch fails" in `docs/product/switching-session-accounts.md`; or why a folder a
request is scoped to cannot be read), and recognized operating-system causes provide the remedy. Octoboard's database
that could not be read or written always gets the data folder's remedy by the cause the daemon names, ahead of any
operating-system cause and of any remedy the action has (see above). Otherwise a recognized operating-system cause
takes precedence over the others — worded for Octoboard's data folder where the action writes only Octoboard's own
data (see above) — except for a switch's copy that failed and could not put back an older item: that is classified by
the item put aside, and the operating-system cause's remedy is given as well; except for a file the user picked that
could not be read, which keeps its own remedy for reading a file (see "When the file fails" in
`docs/product/configuration-export-and-import-dialogs.md`); and except for a denied read of the
project's files, which keeps its own remedy (see above) — each whatever operating-system cause it names; and except
for an alert that states only its cause (below), which gives no remedy at all. A failure whose named cause is
not one the window knows stays unexpected, except a folder a request is scoped to that cannot be read, which gets the
remedy for any other cause (see above). An unfamiliar failure does not get generic retry advice merely because it
occurred during a familiar operation. A failed automatic account switch has nothing left to retry, so none of its
remedies says to try again, and of its cause's remedies it keeps only the copy-out advice for an item kept aside, the
remedy for what the system said, and the data folder's remedy for Octoboard's database that could not be read or
written, each without its step to retry (see "When the switch fails" in
`docs/product/automatic-account-switch.md`). So does a handoff that failed once the receiving session was running
(`handoff_move_failed`, `handoff_archive_failed`), the work having moved: it gives the remedy of the failure it carries
without a step to retry or redo the handoff, and is titled "Could not finish the handoff". The nested failure's own
recovery line is not shown, since it would say to retry: a locked original is answered with "Open the original
session's action menu and choose Unlock", and running sessions that block it with the same archive-them line without
its step to retry. What the
failure left behind is then said whatever the cause is, including an unexpected one: after a failed archive, that the
original session is still open and is to be archived by the user when no longer needed; after a failed move,
that both the original session and the new one are running, so the user is to check which one holds the work and archive
the one no longer needed (see "When a handoff fails" in `docs/product/handing-off-sessions.md`).

**An alert whose body is the daemon's message, where that message already says what to do**, adds no remedy line of
its kind after it: the message's own step is the remedy — "Reopen it first." for an archived session in a handoff, the
step of a launch failure whose configuration directory cannot be reached, the step of `directory_unreadable`. Its
classification, and any remedy button it has (see below), stay as they are. An alert whose body Octoboard words for the
operation keeps its kind's remedy line.

**An alert that states only its cause** says what failed or refused and why, and nothing after it: no remedy line, no
request to report an issue and no remedy button. A recognized operating-system cause its system text names is said
instead as a sentence of its own right after the failure's — that the disk is full, that access was denied, or that the
connection failed — as the cause, not as what to do; the system's own text stays under **Error details**. It is used for the refusals and failures of removing an account with its directory moved to the
Trash (`account_has_running_sessions`, `account_directory_protected`, `account_directory_shared`,
`account_directory_trash_failed`; see "When a removal is refused or fails" in `docs/product/removing-accounts.md`) and
for a login refused because its account is being removed (`account_being_removed`; see "How a login ends" in
`docs/product/logging-accounts-in.md`).

**A remedy that lives in Settings' Agent accounts section has a button** in the footer, a secondary action before the
acknowledgement button, instead of the step naming where to go:

| Failure | Button | What it opens |
|---|---|---|
| The agent is not added (`agent_not_added`) | **Add agent** | Settings on Agent accounts, with the Add agent dialog in front (see "Adding an agent" in `docs/product/agent-accounts.md`) |
| An account problem (`unknown_account`, `provider.grok.home_not_initialized`) | **Manage accounts** | Settings on Agent accounts |
| An account that is turned off (`account_disabled`) | **Manage accounts** | Settings on Agent accounts, where it can be turned back on (see "Turning an account off" in `docs/product/agent-accounts.md`) |
| An account that is not logged in (`account_not_signed_in`), of an agent Octoboard can log in (for any other the alert says how to log in instead and has no button; see "Agents Octoboard cannot log in" in `docs/product/logging-accounts-in.md`) | **Manage accounts** | Settings on Agent accounts, where it can be logged in to (see "An account that is not logged in" in `docs/product/account-quotas.md`) |
| No account that can run a session (`no_usable_account`), the alert listing under its sentence each account tried and why | **Manage accounts** | Settings on Agent accounts, where one can be turned back on or logged in to (see "When the agent or the account cannot open a session" in `docs/product/opening-sessions.md`) |
| An account that has reached its usage limit (`account_quota_exhausted`) | **Manage accounts** | Settings on Agent accounts, where the usage and resets of the other accounts are shown |
| A usage limit reset refused because the account is not logged in (`reset_credit_not_signed_in`) | **Manage accounts** | Settings on Agent accounts, where it can be logged in to before the reset is redeemed again (see "How a redeem ends" in `docs/product/usage-limit-resets.md`) |
| The added agents not being as the change expected (`agent_already_added`, `agent_order_invalid`) | **Manage accounts** | Settings on Agent accounts |

Pressing the button acknowledges the alert and opens Settings there, above whatever dialog was open; when Settings is
already open, it moves to that section instead (see "Opening and closing Settings" in `docs/product/settings.md`). The
step in the alert's body then says only what to do, such as adding the agent and trying again. The details of a
scheduled task's failed run show the same remedy and button (see "Run history" in
`docs/product/scheduled-tasks-page.md`).

**A remedy that needs a tool installed has a link to get it**: the Git that cannot be found (above) has **Download
Git** in the footer, a link in the shape of a secondary button with the external-link glyph, before the acknowledgement
button. Pressing it opens Git's download page, `https://git-scm.com/downloads`, in the browser, and does not acknowledge
the alert; a page that does not open is reported as any other link that does not open, in an alert of its own
(described below). The same link stands before **Try again** where there is one among a compact alert's buttons,
at the end of a failure mark's popover (see "Failures shown on the screen" and "Failures, warnings and notes marked
at their point" above), or in an empty-state failure's row. Those places show the missing Git's sentence and remedy as
the error alert does. They include the branch badge's failure mark (see "The branch badge" in
`docs/product/project-git-status.md`), the project pane's Git mode (see "The repository and its worktrees" in
`docs/product/project-pane-git-mode.md`), the add-project form's check of a repository URL (see "Associating a project" in
`docs/product/projects.md`), the handoff dialog's check of the branches that move (see "Handing off from the window" in
`docs/product/handing-off-sessions.md`) and a project removal's mark for what goes with the folder (see "With a
project's folder moved to the Trash" in `docs/product/branch-and-worktree-cleanup.md`). If opening **Switch branch**
finds no Git, its status icon's tooltip explains the remedy (see "Switching the local branch" in
`docs/product/project-git-actions.md`).

**A model-change remedy has a Change model button** when the alert identifies its session: an unsupported launch setting
returned by Change model (`invalid_launch_setting`), or a restart that did not come up (`model_change_did_not_come_up`).
The remedy names Change model as an inline control reference; the restart failure explains that the session is
interrupted and can be resumed or have its model changed. The secondary footer button acknowledges the alert, then opens
Change model for that session. It opens nothing while another dialog, Settings or a pending question is already open,
and nothing if the session no longer exists. The alert is still acknowledged in those cases. There is no button while
the session's status is unknown (see "Status unknown" in `docs/product/session-statuses.md`). A session that is archived
is handled by the Change model dialog's failure modal (see "Changing a session's model and effort" in
`docs/product/model-and-reasoning-effort.md`).

**A recovery the application can make itself has a button of its own**: the alert that the daemon exited unexpectedly
has **Restart**, which acknowledges the alert and restarts Octoboard (see "Restarting from a daemon failure" in
`docs/product/application-lifecycle.md`). Such an alert is an unexpected failure, so beside **Report issue** the button
is the footer's primary, with no acknowledgement button (see "The error alert" above); where the platform cannot open
links, and there is no **Report issue**, it is a secondary button before the acknowledgement button.

**A plain alert** is a known refusal that says what happened in its own sentences, with no remedy line added after them,
no request to report an issue and nothing but its acknowledgement button. It is used for a request the daemon
refuses because it is shutting down
(`daemon_shutting_down`; see "Quitting" in `docs/product/application-lifecycle.md`), as for typing a planned stop
dropped (see "While the terminals are handed over" in `docs/product/planned-restart-and-planned-stop.md`), and for a
second push of a project whose push is still running (`push_in_progress`; see "Pushing the current branch" in
`docs/product/project-git-actions.md`), and it is the form of every failure modal (see "The failure modal" above). A
switch confirmed onto an account turned off, or found not logged in, after the confirmation opened is not a plain alert:
it has the remedy and the **Manage accounts** button above, except an account found not logged in of an agent
Octoboard cannot log in, whose alert says how to log in instead, with no button (see "Agents Octoboard cannot log in"
in `docs/product/logging-accounts-in.md`).

**An unexpected failure** explains that it may be a bug the user cannot resolve in the current interface. The alert
keeps the error explanation and offers expandable diagnostic details, **Error details**, when the original message or
stack trace adds information to its summary. This includes diagnostic strings and errors from another rendering
context, even when they have no stack trace. It asks the user to use **Report issue** to file an Issue with the steps
that led to the failure.

**Report issue** is a secondary action in the footer, before the acknowledgement button, with a trailing
external-link icon; beside an alert's own recovery action, the two fill the footer and the close button acknowledges
(see "The error alert" above). The guidance names it with a non-interactive inline reference; only the footer action is a link. It
opens the explicit `issueUrl` configured in `config/app.json` when the user activates it, as a new Issue prefilled
with a title and a body that describe the failure, its personal information removed (see `docs/product/issue-reports.md`).
Repeated activation is blocked while opening is pending. It does not create the Issue itself, and attaches no
screenshot or file. The error stays open until acknowledged.
If opening the page fails, a separate actionable error immediately appears above the original error, titled "Could not
open the Issue page", saying that the browser did not open the Issue page and so its address is shown below, with the
bare address, with no prefilled title or body, as selectable text on a line of its own, and the remedy to copy it, open
it manually in the browser and describe the steps that led to the error when reporting; the reason the system gave,
where it gave one, is under that alert's **Error details**. Acknowledging that failure
returns to the original pending error. Any other link Octoboard has the system open in the browser that does not open
is reported the same way, in an alert of its own titled "Could not open the link", with its address on a line of its
own and the remedy to check that the application it needs is installed or to open the address manually. Where the
desktop platform cannot open external links, there is no **Report issue**: the guidance includes the bare address as a
selectable chip, asking the user to open it in the browser to report the failure and to describe the steps that led to
it.

**A batch of failures**, such as a set of account switches, uses one acknowledgement dialog listing each failed item.
It gives each failed item only its short reason, and says each remedy once after the list: a code's own remedy once
for that code, and one sentence per kind of remedy for the rest (see "The alert for failed switches" in
`docs/product/switching-session-accounts.md`).

If any item is unexpected, the dialog adds one shared Issue-reporting instruction and the same Issue entry or manual
address described above, the report describing every item of the batch (see "Which failures a report describes" in
`docs/product/issue-reports.md`); it does not replace the other items' remedies with a common instruction.
The footer carries a remedy's button (see above) only when every failure in the batch has that same remedy. A batch
whose items have raw text of their own, such as a set of account switches, sets **Error details** apart by item, a
heading naming the item over its own block, in place of the details worked out from the errors: it shows the
disclosure whether or not a failure is unexpected, and leaves out an item whose raw text adds nothing to its reason.
When no item of such a batch has raw text, the alert has no **Error details** at all, even when a failure is
unexpected. The result or retry controls remain available after acknowledgement under the operation's own rules.
