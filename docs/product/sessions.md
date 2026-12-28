# Sessions

A **session** is one agent CLI process, running in a workspace's or a project's working directory and rendered in a
terminal the user types into directly, the session's **conversation view**. Octoboard is not an agent and not a terminal of its own: it starts the agent's
own binary and shows it as it is. What it adds to each launch, and what it guarantees it does not change, is in
`docs/product/launching-agents.md`.

## Hub sessions and project sessions

| | Working directory | Where it appears |
|---|---|---|
| Hub session | the workspace's working directory | the hub sessions section |
| Project session | the project's directory | under that project |

**A workspace may hold any number of hub sessions running at once.** Opening, resuming or reopening one never checks
what else is running in the workspace, and the sidebar lists every one of them that is not archived, each as its own row,
in the hub sessions section above the project list (see "The hub sessions section and the project list" in
`docs/product/sidebar.md`).

A hub session's row follows a session row exactly — the same status glyph, its agent's icon, its title, a pin button
when pinned, and selecting it resumes it when it is interrupted, as selecting an interrupted session's row does. Its
action menu is a session row's (see "Session rows" in `docs/product/sidebar-session-rows.md`), including **Colour**
(see "The binding badge" in `docs/product/sidebar-session-rows.md`). **Delete** takes the place of **Archive** while
the hub session has never been used (see "Deleting an unused session" in `docs/product/deleting-sessions.md`);
there is no Resume item, for the same reason. A hub session's title is
renameable, like a project session's; its default is under **Name prefix** in "The session dialog" in
`docs/product/opening-sessions.md`.

The user archives a hub session from its own row's menu, as any session is archived; the hub session can also
archive itself once every session under it is archived (see "A session archiving itself" in
`docs/product/hub-orchestration.md`). Archiving it moves it among the workspace's archived hub sessions; these are not
reached from any one row, but from the workspace's own menu, which offers **View archive** — a submenu of the workspace's
newest archived hub sessions, each of which can be selected, and the way to the archive view of all of them (see
"The workspace header" in `docs/product/sidebar.md`). The workspace header's **New hub session** button opens the
session dialog described in "The session dialog" in `docs/product/opening-sessions.md` — whereas resuming or reopening a
hub session keeps its recorded agent and account; only switching accounts changes its account (see "Agent config
directories" in `docs/product/workspaces.md` and `docs/product/switching-session-accounts.md`).

A hub session carries no project; it runs in the workspace's working directory. It is given Octoboard's orchestration
tools and dispatches work to sessions in the workspace's projects — see `docs/product/hub-orchestration.md`. Because it
belongs to no project, archived hub sessions belong to the workspace rather than to any project.

A project session bound to a hub session carries that hub session's **binding badge** wherever it is listed, and
the hub session's own row shows the same colour (see "The binding badge" in `docs/product/sidebar-session-rows.md`).

A project session has a **role** and a **reporting relationship**. A **Coordinator** can create and manage child
sessions in its own project; a **Worker** cannot. An **independent** session answers directly to the user; one that
**reports to a parent session** takes work from that parent or the user. A coordinator can be independent or report
to a hub session; a worker reports to a hub or project session. The permitted combinations, tools and
transitions are in `docs/product/hub-orchestration.md` and `docs/product/changing-session-owners.md`.

The parent session is also called the `owner` in APIs and tools. A project session opened without a **Report to**
choice, or on an approved `request_session`, is an independent coordinator. One created by a project coordinator with
`open_session` is a worker; one created by a hub session with `open_session`, or with the **Report to** choice
naming a hub session, is a coordinator. Every session can read other sessions and share information with them, but
information from a session other than its parent does not redirect its work (see
`docs/product/information-between-sessions.md`). Every session can also ask the user to start an independent session in
any project or workspace (see `docs/product/session-requests.md`).

Selecting a session also gives the window's right pane, beside the conversation view, to the session's own owner: a hub
session, whose **report panel** it holds (see `docs/product/report-panel.md`), or a project session's project, whose
**Files panel** it holds (see `docs/product/project-pane.md`). When the right pane shows something else is in "What the
right pane shows" in `docs/product/window-layout.md`.

## Where sessions are listed

Sessions are listed in the sidebar, one workspace at a time: its hub sessions in the hub sessions section, a
project session under its project. Archived sessions are not listed among the others; they are reached from their
project's action menu or, for a hub session, the workspace header's action menu, and from the archive view. Everything
about the sidebar — its rows and menus, the order sessions are listed in, pinning, the archive view and how selecting a
session works — is in `docs/product/sidebar.md`, `docs/product/sidebar-project-rows.md`,
`docs/product/sidebar-session-rows.md`, `docs/product/order-of-projects-and-sessions.md` and
`docs/product/archive-view.md`; focus mode is in `docs/product/focus-mode.md`.

## Opening a session

Opening a session — the session dialog, opening one with defaults, what refuses it, and which agent, account, model and
reasoning effort it uses — is described in `docs/product/opening-sessions.md`; opening one on an existing conversation
by its session ID, in `docs/product/resuming-a-conversation-by-its-session-id.md`.

## Session statuses

The statuses a session goes through, their glyphs, what they are derived from and the raised hand are described in
`docs/product/session-statuses.md`.

## Locking a session

Locking is the user's protection against archiving or deleting a session. Every session starts unlocked. The lock is shared by every client, survives a daemon restart, and stays
set when the session is resumed or reopened. Locking does not change its position in a list, its status, or its binding.
A locked session is also exempt from automatic interruption when idle on another build (see "Holders of other builds"
in `docs/product/process-holders.md`).
The controls are described in "Session lock controls" in `docs/product/sidebar-session-rows.md`. Agents have no tool to
lock or unlock a session.

An archive or deletion that includes a locked session is refused with `session_locked`, identifying that session, and
changes nothing. This covers the session itself, an owner's sessions at both levels, deleting archived sessions in bulk,
removing a project, and deleting a workspace. A locked descendant blocks archiving or deleting its owner, even when the
descendant is already archived. A bulk operation is refused as a whole rather than skipping locks. Unlock the protected
session before retrying. A completion report still reaches its owner but does not archive a protected session or owner
(see "Automatic archiving" in `docs/product/reporting-to-owners.md`).

An archived session cannot be locked: locking one is refused with `session_archived` (reopen it first), decided in the
same step that writes the lock, so a lock never lands on a session archived a moment before. Unlocking an archived
session is allowed, and a lock an archived session already carries keeps protecting it as described above.

While an archive or deletion is in progress, changing any session's lock is refused with `session_lock_busy`; retry
after that operation finishes. A failed lock change leaves the stored lock unchanged. Only the archive or deletion
itself counts: a `done` report still on its way to its owner, and `archive_self` while it judges which branches will
stay, do not block lock changes, and a lock set meanwhile is seen before they archive (see "Automatic archiving" in
`docs/product/reporting-to-owners.md` and "A session archiving itself" in `docs/product/hub-orchestration.md`).

## Archiving, interruption and resuming

Archiving a session, an interruption, resuming and reopening a session without a process, when its conversation can no longer be
resumed, and how long archived sessions are kept are described in `docs/product/archiving-and-resuming-sessions.md`.

## Renaming a session

A session that is not archived offers **Rename** in its action menu. An archived session's menu has no Rename
item. The optional **Name prefix** field contains only the custom prefix. When there is none, the field is empty
with the same placeholder as in "The session dialog" in `docs/product/opening-sessions.md`. This includes a
session with no separately saved default name (see "Displayed names" in `docs/product/session-titles.md`).

Clearing the prefix or entering only whitespace removes it. The window sends the fixed default name in that
case, so the daemon's `rename_session` request still requires a nonempty title. That request and an owner's
`rename_session` tool also accept archived sessions.

## The conversation view

The selected session's conversation view — what its area shows with no session selected, typing into it, its output and
scrollback, reconnecting and loading, an interrupted session's saved preview, links in its output, and what it offers
while a workspace has nothing in it — is described in `docs/product/conversation-view.md` and the docs it points to;
what an archived session shows in its place, in `docs/product/session-history.md`.
