# Moving focus between regions

How `F6` moves keyboard focus between the window's regions: the top bar, the rail, the panes (or the welcome screen
standing in for them, see `docs/product/welcome-screen.md`), the update notice, the connection banner and the toasts,
whose places in the window are in `docs/product/window-layout.md`; when a focus move the window makes on its own shows
a focus ring; and where the window does not move focus after a tap.

## Moving focus between regions with F6

`F6` moves keyboard focus to the next region of the window and `Shift+F6` to the previous one, in a cycle, in this
order:

1. the top bar;
2. the rail;
3. the welcome screen, only while there is no console, when it is the only region of the content panel (see
   `docs/product/welcome-screen.md`); in its place, in the main window of the desktop application while its daemon
   cannot be used, the daemon's state shown in the content panel (see "Without the local daemon" in
   `docs/product/remote-devices-page.md`);
4. the sidebar;
5. the content area of the page of the window that shows, the Remote devices page or the Scheduled tasks page, only
   while it shows, when the archive view, the conversation view and the right pane's panels are not stops (see
   `docs/product/remote-devices-page.md` and `docs/product/scheduled-tasks-page.md`);
6. the archive view, only while it is open (see "The archive view" in `docs/product/archive-view.md`);
7. the Questions card at the top of the conversation view, or the banner it is collapsed into, only while it shows and
   the conversation view is a stop (see "Keyboard focus" in `docs/product/questions-card.md`);
8. the banner of the session's standing notices over the top of the conversation view, only while it shows and the conversation view is
   a stop (see `docs/product/standing-session-notices.md`);
9. the upload notice over the top of the conversation view, only while it shows and the conversation view is a stop (see "The upload
   notice" in `docs/product/dropping-files-onto-a-terminal.md`);
10. the top line of the session's queued messages, while it shows with the composer closed and the conversation view
   is a stop (see "The queue line" in `docs/product/composer-queue.md`);
11. the conversation view;
12. the message composer below the conversation view, only while it shows and the conversation view is a stop. Its
   queue button is reached by tabbing within the composer (see `docs/product/message-composer.md`);
13. the right pane's panels, each a region of its own, in stacking order, except that a maximized panel comes first among
   them (see "Panels and keyboard focus" in `docs/product/right-pane-panels.md`);
14. the update notice, only while it is shown (see "The update notice" in `docs/product/in-app-updates.md`);
15. the connection banner, only while it is shown;
16. the toasts, only while at least one toast is shown.

It works wherever focus is, the conversation view included: there `Tab` and `Shift+Tab` still go to the agent, and `F6` and
`Shift+F6` never do. The same holds in a shell terminal of the Terminal panel, for the shell. With focus in none of the
regions, `F6` goes to the first region shown and `Shift+F6` to the last.

The rail's account quota panel is not a region and does not change the cycle: both keys work as usual while the mouse
has floated it in. A panel opened by a tap or the keyboard is modal, as a menu is, so the keys wait until it closes (see
"Opening the panel" in `docs/product/account-quota-panel.md`). The rail's Processes popover is the same (see "Opening
and closing the popover" in `docs/product/processes-on-the-rail.md`).

**A region not on screen is skipped**: a docked sidebar the user has hidden, the floating sidebar while it is closed,
the rail at 768 px and below while that sidebar overlay is closed, the rail then coming in only with it (see "At 768 px
and below: the rail comes in with the sidebar" in `docs/product/sidebar-drawer.md`), a hover preview of a hidden sidebar
that could dock, hidden floating groups, the right pane's panels when nothing owns the pane
or none of its panels is open, a panel with nothing to take focus (a Files panel while it is still loading, see "Loading
the project pane" in `docs/product/project-pane.md`), the conversation view and the archive view while a maximized panel covers
them (see "Maximizing a panel" in `docs/product/right-pane-panels.md`) or a panel floats over them at 768 px and below
(see "At 768 px and below: one panel floats over the conversation view" in `docs/product/right-pane-panels.md`), and the conversation view
when no session is selected — unless its area is then offering a creation action, which makes it a stop (see "A console
with nothing in it" in `docs/product/conversation-view-with-no-session-selected.md`) — or while the archive view covers
it. With no console the sidebar, the archive view, the conversation view and the right pane are all skipped together, none of
them being on screen, and the welcome screen is the only stop between the rail and the update notice or the connection
banner; with a console the welcome screen is the one skipped. The sidebar counts as shown when it is docked and visible
in the row, or its automatic floating overlay is revealed. A hover preview of a hidden sidebar that could dock remains
excluded. A docked sidebar column that is still easing closed already counts as hidden, and one that is still easing
open already counts as shown (see "The sidebar toggle and the panel toggles" in `docs/product/window-layout.md`). A
right pane panel counts as shown while it is open, docked in the pane's column or maximized, in a revealed floating
group, or floating alone at 768 px and below.

Where focus lands in each region:

| Region | Lands on |
|---|---|
| Top bar | its first enabled control |
| Rail | the current console's avatar, or the rail's first control when there is no console |
| Welcome screen | its New console button; the daemon's state shown in its place, its first control, such as Restart or Report issue |
| Remote devices page, Scheduled tasks page | its first control |
| Sidebar | the selected session's row, or the sidebar's first control when that row is not on screen |
| Archive view | its first control |
| Questions card | the card itself, never an option or a button; in its place, the banner's Show questions button (see "Keyboard focus" in `docs/product/questions-card.md`) |
| Standing notices' banner | its Details button (All notices while there are several), or its Dismiss notice button when it offers neither (see "The banner" in `docs/product/standing-session-notices.md`); when the banner goes while one of its controls holds focus, focus returns to the conversation view |
| Upload notice | its Cancel button; when the notice goes while Cancel holds focus, focus returns to the conversation view |
| Queued messages' line | its View button; when the line goes while one of its controls holds focus, focus returns to the conversation view |
| Conversation view | the conversation view itself, so typing reaches the agent; instead its cover while the session's process cannot be reached (see "While the session's process cannot be reached" in `docs/product/conversation-view-reconnecting-and-loading.md`), or the button its area offers in the conversation view's place while there is one — its cover's Reconnect, or its empty state's Add project, New session or New console session (see "Reconnecting" in `docs/product/conversation-view-reconnecting-and-loading.md` and "A console with nothing in it" in `docs/product/conversation-view-with-no-session-selected.md`); for an archived session, its history in the conversation view's place (see "Keyboard focus" in `docs/product/session-history.md`) |
| Message composer | its editor |
| Report panel | the pager's first enabled button in its header, else Maximize panel or Restore panel size while docked, else Close panel; Tab goes through the remaining header controls to the report page |
| Files panel | its selected tab, Files or Changes, preserving the current mode, although Refresh and Close panel come before it in Tab order; the arrow keys move between Files and Changes, and Tab goes through the tab's controls (the filter toggle, in Files Find in files and Collapse all folders while it is enabled, and in Changes Expand all folders or Collapse all folders while the list is grouped by folder and the button is enabled, then Group by folder), then the content below; Try again while the panel failed to load (see "Loading the project pane" in `docs/product/project-pane.md`) |
| Processes panel | Try again while the first reading of its list failed (see "Loading, refreshing and failures" in `docs/product/processes-panel.md`); otherwise, in a project's panel, its session filter while the field is shown, or its header's filter toggle while the field is hidden; in a console session's, the first tree's Stop, else its Close panel |
| Terminal panel | the shown tab's shell terminal, so typing reaches the shell; instead its cover's Reconnect while that is offered, its cover while the shell's process cannot be reached, and New terminal on its tab row while its project or console has no terminal (see "Keyboard focus" in `docs/product/terminal-panel.md`) |
| Update notice | its first button: What is new while a newer version is offered, including one the daemon cannot install itself; Restart now once the update is installed; Reload when the page is asked to reload into the version the daemon now runs (see "What the browser shows" in `docs/product/server-form-updates.md`); it has none while the update downloads, and F6 then skips it |
| Connection banner | its Retry button; it has none while the banner only says it is reconnecting, and F6 then skips it (a remote daemon's window offers Retry all the while, see "A dropped connection" in `docs/product/remote-daemons.md`) |
| Toasts | the newest toast |

Pressing Retry from the keyboard works as with the mouse. If Retry holds focus when it goes away — because a retry
begins or the banner disappears — focus returns to an open modal dialog: to the control it left while that control is
still available in the dialog, otherwise to the dialog itself. With no modal dialog open, focus goes to the conversation view —
or, where the conversation view cannot take it, where it goes instead (see "With no session selected" in
`docs/product/conversation-view-with-no-session-selected.md` and "Keyboard focus" in `docs/product/welcome-screen.md`).
Pressing Retry with the mouse leaves keyboard focus where it was.

The control focus lands on shows its focus ring, even when the last input before `F6` was the mouse.

**With a modal dialog open**, Settings and the file viewer included, `F6` and `Shift+F6` move focus between the dialog
and the banner's Retry button, when that button is available. Either key reaches Retry from the dialog; either key
from Retry returns to the control focus left while it is still available in the dialog, otherwise to the dialog
itself. The dialog stays open, and once focus is back inside it, Tab stays within it and Escape closes it as usual.
The rest of the window, the update notice and toasts included, remains outside this cycle. While the banner only says
it is reconnecting, or no banner is shown, both keys leave focus where it is.

**With a menu open**, both keys leave focus where it is, even when Retry is available or the menu is inside a dialog.
The menu has to be dismissed before these keys reach Retry. A mouse press can still reach Retry without dismissing
what is open (see "What an open dialog, menu or popover covers" in `docs/product/window-layout.md`).

## The focus ring after a focus move the window makes on its own

A focus ring never results from a mouse press or a tap. When the window moves focus on its own — handing it on as the
part holding it goes away (a panel or a pane closing, a record removed, a dialog closing), or returning it after an
action fails — the destination shows its focus ring only when the last input was a key of a hardware keyboard; after a
press with a mouse, a trackpad, a finger or a pen it shows none. Typing on a touch screen's on-screen keyboard does not
count as a key, and a press with no pointer behind it, such as a screen reader's or a script's, leaves the last input
as it was. Before any input at all no focus ring shows, on any device: neither on what the window focuses as it opens
(the conversation view, for one) nor after a focus move it makes on its own.

## Focus after a tap

After a **tap** — an interaction whose press came from a finger or a pen — the window never puts keyboard focus in a
field that takes text on its own, since that raises the on-screen keyboard over what was just shown; a focus move it
makes on its own shows no focus ring either (see "The focus ring after a focus move the window makes on its own"). A
press with a mouse or a trackpad, or a key — a tablet's hardware keyboard included — keeps the rules described
everywhere else, on any device. Before any interaction at all, the window treats a device whose primary input cannot
hover, such as a phone, as if the last interaction were a tap.

- **A session picked by a tap is shown without focusing its conversation view**; a tap on the conversation view focuses it.
- **Focus handed to the conversation view when what held it goes away or is hidden** — a panel closing, a pane going — is not put
  in the conversation view. While a maximized panel or a panel floating over the conversation view covers it (see "Maximizing a panel" and
  "At 768 px and below: one panel floats over the conversation view" in `docs/product/right-pane-panels.md`), focus goes to that
  panel's landing in the table above, or to its first control that takes no text where the landing takes text;
  otherwise to the archive view while it is open (see "The archive view" in `docs/product/archive-view.md`), and else to the
  top bar's first enabled control.
- **A panel that floats over the conversation view opened by a tap** takes focus by the same rule: in the Files
  panel its selected tab, in the Terminal panel a control of its header, not the shell.

`F6`, `Tab` and the controls themselves work as everywhere else.
