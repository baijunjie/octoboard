# Order of projects and sessions

How the sidebar (see `docs/product/sidebar.md`) orders its projects and sessions, and pinning, which takes part in
that order.

The order depends on the sort the user chooses in Settings, one choice for sessions and one for each of the two
segments of projects (see "Choosing the sort" below). The rules below give each choice.

**Projects** are listed:

1. projects with at least one unarchived session first, including interrupted sessions — the **active** projects —
   then the **inactive** projects, which have none;
2. within each segment, pinned projects first;
3. then by the choice for that segment. For active projects:
   - **Status**: by its most urgent unarchived session's status, in the status order below;
   - **Name**: this rule is skipped;
   - **Recently used**: by when its most recently started unarchived session started, the most recent first.

   For inactive projects:
   - **Name**: this rule is skipped;
   - **Recently used**: by when its most recently ended archived session ended (for a session with no recorded end,
     when it started), the most recent first; a project with no session at all comes after every project that has one;
4. within each of those, by name, case-insensitively and in natural order, so that "item 2" comes before "item 10".

Each rule applies only among projects the rules before it leave tied. A project's most urgent unarchived session
sets its status priority, using the same order as sessions below. An active project comes before even a pinned
inactive one, whatever the choices.

**Inactive** projects end the list and, pinned ones included, are drawn dimmed as one group. Projects with only
interrupted sessions remain at full strength. Pointing at any inactive project, keyboard focus inside one, or an open
menu in one brings the whole inactive group back to full strength while it lasts.

**Sessions** within a project are listed, by the same scheme:

1. pinned sessions first;
2. then by the choice for sessions:
   - **Status**: by status, in the status order below, and among sessions of one rank by when each entered that rank,
     earliest first (see "The order within one status" below);
   - **Recently started**: this rule is skipped;
3. then the most recently started first;
4. then by session id.

The console sessions section lists its console sessions by that same session scheme.

These rules apply **within one level** of the project's list: the sessions the project lists at its own level are
ranked against each other, and the sessions under one owner against each other, each group following its owner wherever
the rules put it (see "Project rows" in `docs/product/sidebar-project-rows.md`). So a pinned session comes first among
the sessions beside it, not first in the whole project, and a session under an owner is never ranked against that owner.
Everything walked in this order follows the nesting the same way, so a session bound to a project session comes after
its owner wherever both appear.

Where Status is chosen, the rows it orders follow status changes as they happen; under any other choice, a session's
status changing while it stays unarchived moves none of the rows that choice orders. Row movement follows "Items moving
within a collection" in `docs/product/collection-motion.md`. The rail's waiting count walks waiting sessions in this
same order (see "The raised hand" in `docs/product/session-statuses.md`).

## The status order

Sessions that need a person to act or look come first. Working and loading sessions follow, then sessions whose
status is unknown and interrupted sessions. The statuses are those of "Session statuses" in
`docs/product/session-statuses.md`:

1. waiting for the user;
2. dormant;
3. paused;
4. done;
5. awaiting instructions;
6. child sessions working;
7. working in background;
8. working;
9. starting and switching account, sharing one loading rank;
10. status unknown, a status a newer daemon gives that the window does not know (see "Status unknown" in
   `docs/product/session-statuses.md`);
11. interrupted.

Archived sessions are not in the lists this order ranks; they are listed separately.

**Starting and switching account** share a rank, including switches still queued in the window that confirmed them.
Sessions at that rank are ordered among themselves like those of any other rank (see "The order within one status"
below). Each session keeps its own status label.

**Reconnecting** sorts by the session's stored status even while an account switch is under way (see "Which status a
session shows" in `docs/product/session-statuses.md`).

## The order within one status

Where Status is chosen, sessions of one rank of the status order are listed by when each entered that rank, earliest
first: a session that has just reached a status goes to the end of its group, and the rest of the group keeps its
order.

When a session entered its rank is the later of two moments:

- **When its stored status last changed**, as the daemon records it with the session: a new session's start, then
  every change of its stored status to a different one; a write that keeps the same status leaves it as it was. The
  daemon keeps it across restarts. A session recorded before the daemon kept this moment counts from when it ended, or,
  if it has not ended, from when it started.
- **When this window saw the session's rank change.** The rank includes what the window works out beyond the stored
  status — paused, working in background, child sessions working, done rather than awaiting instructions, and the
  loading rank of an account switch, including one queued in this window — so a session moving between such ranks
  without a change of its stored status also goes to the end of its new group.

A change of rank this window sees is placed after every entry moment the window knows of, the daemon's included, so
the session goes to the end of its group even when the daemon's clock is ahead of the window's. Sessions that change
rank together, as in the sessions the window receives when it reconnects, are placed in the order of their stored
status changes. What a window saw is its own and lasts only as long as the page: after a reload it starts from the
daemon's record alone. The iOS app orders the same way and keeps what it saw of each device for as long as it runs,
across reconnections. A daemon that does not send that record (a build from before it was kept) leaves the window
ordering by the changes of rank it saw itself. Sessions left tied follow rules 3 and 4 of the session scheme above.

## Choosing the sort

The sort is chosen in the **Sorting** group at the end of Settings' General section (see "Sorting" in
`docs/product/general-settings.md`), one select per part:

| Row | Orders | Choices |
|---|---|---|
| **Sessions** | sessions | **Status** (the default), **Recently started** |
| **Active projects** | projects with at least one unarchived session | **Status** (the default), **Name**, **Recently used** |
| **Inactive projects** | projects with no unarchived session | **Name** (the default), **Recently used** |

A choice applies at once, to the rules above. The three choices make **one sort, shared by every console and every
view**; neither the sidebar nor a focus mode has a sort control of its own. The sort is kept by this client for
itself and survives reloading; it is not shared with other clients and the daemon does not hold it. In the desktop
application each window keeps its own, so changing the sort in a remote daemon's window leaves the main window's as it
is (see `docs/product/settings-the-client-keeps.md`, which also says which windows and tabs share one). A configuration
export that includes the General section carries the sort of the window or tab it is made from, and an import asked to
apply that section sets it on the window or tab that runs the import alone (see "The application settings an export
carries" and "The settings a client holds" in `docs/product/settings-in-a-configuration.md`). If client storage is
unavailable, a choice lasts for the current page load only.

The iOS app offers no choice of sort: it lists sessions and projects by the defaults above.

**What follows the sort**: in the full sidebar, the console sessions section, the project list and each project's
sessions; in a project's focus mode, its session cards and the chips for the console sessions above its left-out
sessions; in a console session's focus mode, its project groups and the session cards under them (see
`docs/product/focus-mode.md`); the order in which the rail's waiting count walks waiting sessions (see "The raised hand"
in `docs/product/session-statuses.md`); the menu bar icon's session lists (see "The icon's menu" in
`docs/product/menu-bar-icon.md`); the list of running sessions in the confirmation for removing a project (see
`docs/product/removing-projects.md`); and the list of running sessions in the confirmation for removing an account with
its directory (see "The confirmation" in `docs/product/removing-accounts.md`). A console session's focus mode lists only
projects with an unarchived session under that console session, so its project groups are all active projects.

**What does not follow it**: other lists of sessions in confirmations, such as the archive confirmation's list of the
sessions under an owner, stay ranked by status. The menu of projects behind a console session's focus-mode header's
**+** lists them pinned first, then by name. The switch strip never ranks by status (see "The switch strip" in
`docs/product/focus-mode.md`).

## Pinning

**Pinning** is the user's own mark on a project or a session, set and cleared from its action menu's **Pin** /
**Unpin**, and cleared by its pin button too; nothing is pinned to begin with. Its only effect is the order above. The
pin is stored by the daemon with the project or the session, so every window and every client sees the same pins, and
they survive a restart. A pinned session stays pinned when it is archived and when it is resumed; an archived
session's menu offers no Pin or Unpin. A focus mode offers no Pin or Unpin for what is in focus, neither in a
project's focus mode header nor on a console session's own card in its focus mode (see `docs/product/focus-mode.md`).

**The pin button.** A pinned project or session shows a pin button: on its row in the sidebar, after the row's markers
(a project's branch badge and status marker, a session's binding badge) and before the buttons that show only on hover,
so that while those are hidden the pin buttons of project and session rows line up in one column at the rows' end; after
the name on a project's heading in a console session's focus mode; and on the status line of its card in a focus mode,
except a console session's own card in its focus mode, which never shows one. It is always shown while the item is
pinned, and is reached with Tab like the row's other buttons. While the pointer is over it or it holds keyboard focus,
its pin glyph turns into the unpin glyph. Its tooltip is "Unpin", while the name assistive technology announces for it
also names the item ("Unpin …"). Pressing it unpins the item, as the menu's Unpin does; a mouse press neither selects
the row nor moves keyboard focus. The button goes away with the pin, so when it held keyboard focus, focus is handed
first to the row or card it was on — or, on a project's heading in a console session's focus mode, to that heading's
**+** button — its focus ring showing only when the last input was a key.
