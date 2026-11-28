# The archive view

A project's, a console session's or a console's full archive opens in the archive view, over the conversation view.

**View all** — in a project's or console's "View archive" submenu, or in a focus mode's archived list — opens the
archive view: **every** archived session of that project, every archived session under that console session (bound to
it, or bound to an archived coordinator that is bound to it), or every archived console session of that console. A
coordinator's own archived sessions are in that console session's archive only while the coordinator is archived too;
while
the coordinator is still live they are in its project's archive alone. A project's heading in a console session's focus
mode is the exception to "that project": its View all opens that console session's archive (see "A console session's
focus mode" in `docs/product/focus-mode.md`). The submenus offer View all whenever their archive is nonempty, so the
archive's reopen and deletion controls remain reachable even when every session fits in the submenu. Focus mode's
preview offers View all whenever it omits any archived session (see "What both views show" in
`docs/product/focus-mode.md`).

**Archive previews** — the submenus above and focus mode's archived list — list the sessions the archive view lists
as rows of their own, most recently archived first, at most ten. A session inset there under its archived owner (see
below) is left out of the preview and reached through View all; every other archived session is a preview row,
including one bound to a project session that is not archived, such as a session of a coordinator that is still
live, and one whose owner is no longer known. A submenu item shows the session's agent's icon, its title and, at the
item's end edge, how long ago it was archived, in muted text; these previews show no context-size chip. Relative
times are worded in the current language, read as now for anything under a minute, and keep up with the clock while
shown, never more than 30 seconds behind it. Resting the mouse on the time shows a tooltip of two lines: the archive
date above the creation date, each identified by its meaning ("Archived …", "Created …"). These are absolute dates
with year, month, day, hour and minute, formatted in the current language and the client's local time zone, as on
the archive view's rows below. The time is not a tab stop, so the tooltip does not open on keyboard focus, and on a
touch screen a tap on it selects the session rather than opening the dates in a popover (see "Tooltips on
indicators" in `docs/product/labels-and-tooltips.md`). Assistive technology receives both dates, the archive date
first, in place of the relative wording; in a submenu they are part of the item's accessible name. A session with
no known archive time shows no time, with no creation-time fallback. The agent icon carries no tooltip in a
submenu. Focus mode's preview rows are described in "What both views show" in `docs/product/focus-mode.md`.

- It **covers the conversation view's area only**: of the right pane only what covers the conversation view's area is cleared, so the
  view shows (see "Clearing what covers the conversation view's area" in `docs/product/right-pane-panels.md`). A docked sidebar
  stays as it is. A sidebar opened over the conversation view by a press — at 768 px and below, or where the sidebar cannot dock
  on a device whose primary input cannot hover (see "When the sidebar cannot dock" in
  `docs/product/sidebar-drawer.md`) — is closed when View all opens the view, since it would cover it; a sidebar card
  revealed by hover is left to its usual dismissal, and arriving at the view by Back or Forward closes no sidebar. The conversation view goes on running beneath it and is not resized.
- Its header says how many archived sessions there are, over the title "Archived sessions" (for console sessions,
  "Archived console sessions"; for sessions under a console session, "Archived bound sessions"), with **Delete all**
  while there is at least one, and a **Close** button. Which project, console session or console it is for is shown in
  the top bar's breadcrumb (see "The top bar" in `docs/product/window-layout.md`).
- The list is in the order the sessions were archived, most recent first. It shows 30 rows and adds 30 more each time
  its end is scrolled into view. A spinner marks the end while more rows are available. Each row shows the
  session's agent's icon, its title and, under the title, its **model
  line**, followed by its context-size chip when the context size is known and above zero (see "The context-size chip"
  in `docs/product/session-context.md`, which also has the iOS app's ring). The model line reads as a focus mode session
  card's does — the account the session runs under, then its model and reasoning effort — and the agent's name is not
  shown on the row (see "What both views show" in `docs/product/focus-mode.md`); it fades where it is cut off, with its
  full text as its tooltip while cut (see "Names too long for their space" in `docs/product/labels-and-tooltips.md`).
  The agent icon's tooltip lists the account, model and effort under the agent's name, as on a session row (see "Session
  rows" in `docs/product/sidebar-session-rows.md`). The row's accessible name ends with "<model> · <effort>" alone, as a
  focus mode session card's does. At the trailing end, a metadata block shows only dates: the archive date first, when
  known, then the creation date, each identified by its meaning. These are absolute dates with year, month, day, hour
  and minute, formatted in the current language and the client's local time zone. An unknown archive date is omitted;
  the creation date never stands in for it. The date block sits flush at the row's end in the reading direction, on the
  right in a left-to-right language. The row's action buttons — **Open in the agent's app** (only where offered, see
  below), **Reopen** and **Delete**, in that order — show only while the row is hovered or holds keyboard focus, and are
  still reached with Tab. Hidden, they take no room, so a resting row's title runs up to the date block; shown, they
  appear just before the date block (to its left in a left-to-right language), which stays at the row's end, and the
  title gives up room for them, cut off if it must be. On a pane too narrow for one line, the date block moves onto a
  line of its own, still at the row's end; while the row is hovered or focused the buttons join it there, so such a row
  grows by a line when its buttons appear. On a device whose primary input cannot hover — a phone, or a tablet's touch
  screen — they always show. They are icon-only buttons with filled backgrounds distinct from the hovered row; Delete
  uses a soft danger fill. Each one's tooltip is the action's short name, while the name announced for it also names the
  session (see "Tooltips on icon-only controls" in `docs/product/labels-and-tooltips.md`).
- A session whose owner is **a project session listed here too** — an archived session of an archived coordinator, or
  of any archived project session that had started sessions — is **inset under that owner**, with rounded connectors
  as in "Project rows" in `docs/product/sidebar-project-rows.md`, and follows it instead of being ranked against the
  rows beside it; one whose owner is not in the list is listed on its own. The row's accessible name also names the
  owner, in the wording a session row uses (see "The binding badge" in `docs/product/sidebar-session-rows.md`). The 30
  rows are counted as rows, so an inset row is never shown before the row it is inset under.
- **Selecting a row** — clicking it, or `Enter` or `Space` on it — selects its session, which closes the view (see
  "Selecting a session" in `docs/product/sidebar.md`): the session is shown still archived, its history in place of its
  conversation view and the card that offers Reopen over it, just as when it is selected from a preview. Selecting it does not
  reopen it. Pressing one of the row's action buttons does not select the row. The row of the selected session is
  marked as selected.
- **Open in the agent's app** — labelled for the application, as "Open in Claude app" — opens the session's
  conversation in its agent's desktop application (see `docs/product/opening-a-session-in-its-agents-app.md`). It is
  offered on a row only while that agent's application is installed on the daemon's host; a Grok Build row has none.
  For a session with no conversation yet it is unavailable, its tooltip saying why, and pressing it does nothing (see
  "How such a control behaves" in `docs/product/controls-unavailable-for-a-reason.md`). Where the application may not
  see the conversation, its tooltip carries that warning under the action's name. Opening the view asks the daemon
  afresh which applications are installed, and each row with a conversation is asked about once, as it is listed,
  whether the application can see that conversation.
- **Reopen** resumes the session and selects it, which closes the view (see "Selecting a session" in
  `docs/product/sidebar.md`).
- **Delete** deletes that session, with the confirmation rules in "Deleting archived sessions" in
  `docs/product/deleting-sessions.md` — for an archived owner, listing the archived sessions
  under it that are deleted with it; **Delete all** asks for confirmation, naming how many, then deletes every archived
  session in the view's scope — for a console session's archive, the archived sessions under it and not the console
  session itself; for a console's archived console sessions it also says how many archived sessions under them are
  deleted with them. Its counts are taken from the archive as it is now and follow it while the confirmation is open,
  since what is deleted is whatever is archived in the scope when the deletion is confirmed. Once the scope has no
  archived session left while the confirmation is open — such as everything deleted or reopened from another window
  or client — the confirmation closes by itself; when its own confirmed deletion empties the archive, it closes once
  that deletion has been answered. What deleting does and does not remove is in "Deleting archived sessions" in
  `docs/product/deleting-sessions.md`.
- With nothing archived — including after everything has been deleted — the view stays open and says there are no
  archived sessions.

Archive rows, including inset sessions, follow "Items moving within a collection" in
`docs/product/collection-motion.md`.

**It closes** on its Close button, on `Escape` while keyboard focus is in it, when a session is selected (from it or
from anywhere else, as in "Selecting a session" in `docs/product/sidebar.md`), when this window opens a new session,
when another console is made the current one (see "What switching console shows" in `docs/product/console-switcher.md`),
on a move Back or Forward to a place without it (see `docs/product/navigation-history.md`), and by itself when its
project, its console session or its console no longer exists. Closing it hands the keyboard focus it held, or focus left
on nothing, to the conversation view once the view has closed, or where the conversation view cannot take it, to what takes it in the
conversation view's place: an archived session's history (see "Keyboard focus" in `docs/product/session-history.md`), or, with no
session selected, the creation action the empty panel offers, else the top bar's first enabled control (see "With no
session selected" in `docs/product/conversation-view-with-no-session-selected.md`). After a close the user made — every
way above but the last — the focus ring follows the input that closed it: it shows after a key, and not after a pointer
press. After the view closed by itself, the ring shows only when the last input was a key (see "The focus ring after a
focus move the window makes on its own" in `docs/product/moving-focus-between-regions.md`).

The view slides up from below on opening and slides down on closing, each over 240 ms. Closing takes effect at
once: selection and navigation do not wait for the animation, and the departing view no longer accepts input or
keyboard focus. With reduced motion requested by the system, the view opens and closes without animation.

It takes keyboard focus as it opens, so keystrokes stop reaching the conversation view it covers. While it is open, nothing it
covers in the conversation view's area — the conversation view, an archived session's history, and the covers, cards and bars over them —
can be focused or reached by assistive technology, so `Tab` from the view's last control does not reach them. Keyboard
focus in that area as the view opens moves to the view at once. Whatever hands keyboard focus to the conversation view while the
view is open — a move Back or Forward that leaves focus on nothing, for one (see "Moving back and forward" in
`docs/product/navigation-history.md`) — puts it on the view itself instead, after a tap too, unless a panel covers the
conversation view's area, maximized or floating over it at 768 px and below (see "Maximizing a panel" and "At 768 px and below:
one panel floats over the conversation view" in `docs/product/right-pane-panels.md`). What the covered area would tell assistive
technology meanwhile — the sentences of the conversation view's covers and card, its recovered-display note, and the
session history's loading, empty and unavailable states — is told once the view has closed; a failed history is still
announced as it appears. Focus stays in it after a deletion: when the deletion takes away the control focus was on or
would go back to — a row's Delete, or Delete all, including a Delete all confirmation that closes by itself because the
scope has emptied — focus goes to the view's Close button, its focus ring showing only when the last input was a key
(see "The focus ring after a focus move the window makes on its own" in `docs/product/moving-focus-between-regions.md`).
The same goes for a Delete all pressed with the pointer once its confirmed deletion is done; cancelling that
confirmation leaves focus on the view itself. It is a region of its own in the `F6` cycle (see "Moving focus between
regions with F6" in `docs/product/moving-focus-between-regions.md`). When the sidebar cannot dock, opening the archive
view closes an explicitly opened sidebar overlay. A sidebar revealed by hover follows its usual pointer and
keyboard-focus dismissal rules.