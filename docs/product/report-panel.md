# Report panel

The **report panel** is the right pane's Report panel, to the right of the conversation view (to its left under a right-to-left
language, see `docs/product/right-to-left-layout.md`): a card like any other in the right pane, with its own toggle in
the top bar (see `docs/product/right-pane-panels.md`), showing the pages a session pushed. Two kinds of session push
pages: a **hub session** and a **project coordinator**, whether independent or reporting to a parent (see
`docs/product/hub-orchestration.md`). A **worker** has no report panel tools; becoming a worker withdraws the session's
pages (see "When a session becomes a worker" below).

**Pages belong to the session that pushed them**, not to its workspace or project: each session has its own pages, and
the panel shows those of the selected session only, so two sessions never share a history.

- **A hub session**: the report panel comes first in its right pane, followed by its Processes panel (see
  `docs/product/processes-panel.md`). Their arrangement follows "Opening and closing panels" in
  `docs/product/right-pane-panels.md`. Selecting the hub session gives it the right pane, where the report panel
  shows while it is open.
- **A project session**: its Report panel comes first in its project's right pane, followed by the project's Terminal,
  Files and Processes panels, arranged at most two per column. Those panels stay the project's own and are shared by
  all its sessions. It is offered only while the selected project session has pages, or listing them failed (see "A
  project session's Report panel" in `docs/product/right-pane-panels.md`).

When the right pane shows something else instead — a project's Files panel in a hub session's place, or nothing — is
in "What the right pane shows" in `docs/product/window-layout.md`. How the panel is opened, closed, floated in and
maximized is in `docs/product/right-pane-panels.md`, and how wide the pane is and how the user resizes it in
"Resizing the sidebar and the right pane" in `docs/product/pane-docking.md`.

A page is a tree of components the session builds from a fixed catalogue — Markdown, callouts, tables, charts and the
rest — which Octoboard draws with its own interface components, for anything better shown than typed into the
conversation view: a table, a comparison, a report. The catalogue is in `docs/product/report-page-components.md`. **A
page is read-only**: it takes no input, and whatever the session asks the user, a decision or a value to fill in, it
asks in the Questions card (see `docs/product/questions-card.md` and "Every page is read-only" below).

## Pushing a page

The session pushes a page with its `show_page` tool (see "The hub session's tools" and "Project coordinators' tools"
in `docs/product/hub-orchestration.md`), whose arguments are the page itself: an optional `title` and `body`, the
components top to bottom (see "The page object" in `docs/product/report-page-components.md`). The call answers with the
new page's **id**, by which the session later reads back or withdraws it. Its description tells the session
to read the catalogue with `page_guide` before its first page (see "The page guide" in
`docs/product/report-page-components.md`).

**A page that does not pass the daemon's checks is refused, and nothing is stored or announced** (see "Checking a page
when it is pushed" in `docs/product/report-page-components.md`). The refusal names the failing location as a JSON path
(such as `body[2].children[0].options[1].value`) and what is wrong there, and carries the JSON Schema of the failing
component's kind, or of the page object when the failure is in it, so the session can correct the page and push it
again without another call. Nothing in a page is silently dropped.

A push is also refused, and leaves no page, when the session is a worker by the time the page is
stored — a binding made while the call was under way. A page withdrawn while it is being pushed — by such a binding,
or by a `delete_pages` of the same session's — is refused too, rather than its id handed out, and every window is told
it is deleted, so no panel keeps it.

**Each revision is a new page.** To revise a report, the session calls `show_page` again with the complete revised
report. Even with the same title, the new page gets its own id and the earlier page stays in the history. The panel
keeps the page already in view (see "Paging through the history" below).

An older daemon can send an in-place revision. The page keeps its position in the history and the pager stays on
the page the user was reading. A live revision counts as an arrival for maximization and unseen pages, with repeated
revisions of the same unseen page counted once. A revision of the page in view is announced to assistive technology.
If the focused control disappears, focus moves to the start of the Report panel.

## Pages that maximize the panel

A new page in the session whose reports the right pane shows opens and maximizes the Report panel if it is closed,
off screen or empty (see "Maximizing a panel" in `docs/product/right-pane-panels.md`). This applies to a hub session
and to the selected project session, even while the user is typing. **If a report is already in view, the panel keeps
its size and the page stays in place.** A live in-place revision from an older daemon still maximizes the panel.

- **Only a live arrival counts**. Listing pages when the window opens or reconnects, receiving a page for another
  session, receiving a repeat or stale revision from an older daemon, and deleting a page maximize nothing.
- **The user can restore or close the panel** as with any maximized panel. A new page reopens a closed panel and leaves a restored panel in place.
- **A question set and a page arriving together**: a page that opens or maximizes the panel covers the Questions
  card. An arrival while a report is already visible leaves the card in place. A new set restores a maximized panel once (see "Where the card shows" in
  `docs/product/questions-card.md`).
- **Where panels float**, the report comes on screen immediately. Above 768 px the right group appears without
  changing its pin setting. At 768 px and below the Report panel floats in place of any other floating panel.
  In both cases the report is maximized when the pane docks again (see "Floating a panel in" and "At 768 px and
  below: one panel floats over the conversation view" in `docs/product/right-pane-panels.md`).

## Unseen pages on the Report toggle

Each window counts, per session, the pages pushed that the user has not yet seen there. Each new page counts
separately, even when several have the same title.

**A page is seen only when it is the page the Report panel displays while the panel is on screen** (when a panel is
on screen is in "The panel toggles in the top bar" in `docs/product/right-pane-panels.md`). A panel that is open but not on screen —
in a hidden floating group, or with a page such as Remote devices covering the window — and a session not selected
mark nothing as seen.

- **The panel coming on screen starts at the oldest counted page**, in the history's order, and only that page leaves
  the count: with five counted, opening the panel leaves four. The others stay counted until the user pages to each of
  them, or closes the panel and opens it again, which starts at the oldest one left (see "Paging through the history"
  below).
- A page pushed while another page is in view counts until the panel displays it. The first page pushed to an empty
  panel on screen appears immediately and leaves no badge.
- Withdrawing a counted page removes it from the count. Pages loaded from history add nothing.

The **Report toggle** shows the selected session's count in an amber badge, whether the panel is open or not. Its
label, which is also its tooltip and accessible name, adds the count to what pressing it will do: show the report
panel while it is not on screen, hide it while it is, each with the number of unseen pages. Above 99 the badge reads
**99+**, while the label gives the full count. At zero there is no badge and the label is the toggle's plain one.

On reconnect, the window keeps its counts and drops withdrawn pages as it refreshes each session's page list.
Reloading the window clears all counts.

**The iOS app** counts unseen pages per session on each device. Live updates to the same page count once
until its latest revision is shown. Reconnecting keeps the counts and a refreshed list removes withdrawn pages.
The Report button has an amber badge shaped like the Processes badge. VoiceOver reads the full count with the
button's action.
Opening Report shows a loading indicator until the first listing finishes, then starts at the oldest unseen page
or, if there are none, the newest page. A new page leaves the page being read in place and updates the total
and **Next page**. Only the displayed revision counts as seen, and only while the app is active and the report
is visible. Switching tabs or covering the report with Questions leaves arrivals unseen. When the report comes
back into view it shows the oldest unseen page, if any.

## Reading back the pages pushed

The session reads back the pages it has pushed with its `list_pages` tool, offered to the same sessions as `show_page`.
It reads only the caller's own pages, the same ones its report panel pages through: another session's pages are no more
readable to it than they are in that session's panel.

- Without arguments it answers with `pages`, every page the caller pushed, oldest first, each as `page` (its id, as
  `show_page` returned it), `created_at` (milliseconds since the epoch), `content_bytes` (the size of its content as
  JSON, in bytes) and `title` (the page's `title`; `null` when it has none). The content itself is left out.
- With `page`, a page's id, it answers with that one page in full: `page`, `created_at`, `title`, `content` (the page
  with its title, component tree and embedded images) and `submission` (what a page
  stored with a form was submitted with, `null` for every other page; see "Pages stored with a form" in
  `docs/product/report-page-components.md`). An id that is not one of the caller's pages — another
  session's included — is refused, the same way as an id that names no page, so the answer does not reveal that the
  page exists.

Both `content` and its byte count exclude the file origins the image dialog uses. Pushing the returned Markdown
again keeps the snapshots but gives them no file actions. To associate a new page's images with their files, attach
the files again (see "Local image files" in `docs/product/report-page-components.md`).

## Withdrawing pages

The session withdraws pages it has pushed with its `delete_pages` tool, offered to the same sessions as `show_page`.
Deleting is for good: there is no undo.

- It takes exactly one of `pages`, a non-empty list of page ids (as `show_page` and `list_pages` give them), or
  `all: true`, every page the caller pushed. Neither, both, an empty list or a list that is not of ids is refused.
- **Only the caller's own pages can be deleted, and a call is all or nothing.** A named id that is not one of the
  caller's pages — another session's, one already deleted, one that never was — is refused, the same way whichever it
  is, so the refusal does not reveal another session's page, and then nothing is deleted, the other ids named
  included. An id named twice counts once.
- It answers with `deleted`, the ids it removed: an empty list when `all` found no page. Of two calls deleting the same
  page at once, only one reports it.

Withdrawn pages leave the pager at once in every window. If the current page is withdrawn, the panel shows the
newest remaining page. Otherwise it stays on the current page, even if that page becomes the newest. When
the last page goes, a hub session's panel shows its empty state (see "Paging through the history" below), while a
project session's Report panel goes, its toggle with it (see "A project session's Report panel" in
`docs/product/right-pane-panels.md`).

## When a session becomes a worker

A session that pushed pages can come to have the worker role in three ways: an independent project session binding
itself to a project session with `bind_to_session`, the user binding one to a project session from the window, and a
coordinator with a parent handed to a project session with `transfer_session` (see
`docs/product/changing-session-owners.md`). Each takes `show_page`, `page_guide`,
`list_pages` and `delete_pages` away from it, and **every page it pushed is withdrawn at once**, as `delete_pages` with `all: true`
withdraws them: the panel follows in every window as in "Withdrawing pages" above. Nothing brings the pages back, a
later release included.

- **Keeping the coordinator role keeps its pages.** Setting a hub session as parent, or transferring a
  coordinator to another hub session, keeps the report panel tools and pages.
- **The agent is told.** The descriptions of `show_page`, `bind_to_session` and `transfer_session`, and what `session_moves_guide` says of the
  latter two, say beforehand that such a binding withdraws the pages, and the
  binding's own word to the session — the `bind_to_session` result, the message a transfer or the user's bind writes
  into it, or the notice at its next launch (see "A change of owner told at the next launch" in `docs/product/changing-session-owners.md`) —
  says afterwards that its pages were withdrawn with the tools for them.
- **Pages a withdrawal missed go when Octoboard starts.** Each time the daemon starts, it withdraws every page still
  held by a session with the worker role — one whose withdrawal failed, say — and the windows are told as for
  any withdrawal.

## Paging through the history

**Every page pushed is kept** until the session that pushed it withdraws it (see "Withdrawing pages" above), becomes a
worker (see "When a session becomes a worker" above), or is deleted itself: a page is deleted
with its session, and so with the session's project or workspace, which delete their sessions (see "Deleting archived
sessions" and "Deleting an unused session" in `docs/product/deleting-sessions.md`, `docs/product/removing-projects.md`
and "Deleting a workspace" in `docs/product/workspaces.md`). Nothing else deletes a page.

The panel's header (see "A panel's header" in `docs/product/right-pane-panels.md`) carries, after its title, left to
right (mirrored under a right-to-left language, except for what `docs/product/right-to-left-layout.md` lists as keeping
its order):

- ◀ and ▶ to step one page back and one forward, and between them the position as "current / total", counted from 1
  with the oldest page first;
- the time the page was pushed, to the minute: the time alone for a page pushed today, the date and the time for an
  earlier one, formatted for the UI's current language (see "What follows the language" in
  `docs/product/language.md`);
- a "Submitted" badge on a page stored with a form that was submitted (see "Pages stored with a form" in
  `docs/product/report-page-components.md`).

The position and the total count the selected session's pages only. Where the header is short of room,
the time is what shortens first (see "A panel's header" in `docs/product/right-pane-panels.md`).

The page itself fills the card under the header and scrolls within it (see `docs/product/scrolling-surfaces.md`).

**Which page the panel starts on** is decided each time it comes on screen (see "Unseen pages on the Report toggle"
above), whichever way it comes: opened by the user or by a page pushed, its session selected, its floating group shown again,
or a page that covered the window left.

- **With unseen pages, it starts at the oldest of them** in the history's order, whatever order they arrived or were
  revised in, and wherever the user was before. Withdrawn pages are passed over.
- **With none, the place the user has paged to is not kept** when the panel was closed or gave way in the right pane —
  another session selected, or Open panel in a project's action menu putting a project's panel in its place: coming
  back to it shows its newest page again. A panel that was only hidden or covered is still on the page it was on.
- **Until the listing answers**, a page pushed or revised ahead of it is not shown in place of one the window does not
  hold yet, such as an older unseen page or the page the user was reading. The
  card shows its header alone, and the page that arrived stays counted. If the listing fails, the panel goes by the
  pages the window holds. A revised page the panel started on before the listing stays in view when newer pages are
  listed after it.

As pages arrive and are listed:

- **A new page never replaces a page in view**, even when the user has paged to the newest one. The page keeps its
  scroll position, keyboard focus and text selection. The total increases immediately and **Next page** becomes
  available. The window announces the arrival once to screen readers. Use **Next page** to read the new pages.
- A hub session with no pages — none pushed yet, or all withdrawn — shows, under the panel's header, an empty panel
  filling the card, saying there are no pages yet (see "The full panel" in `docs/product/empty-states.md`). While the
  hub session's pages are first being listed, the card shows its header alone; keyboard focus on a header control
  stays there when the listing arrives. A project session's Report panel never shows this empty state: it is not offered
  while the session has no pages.
- The pages are listed when the session's panel is shown — for a project session, as soon as it is selected, to know
  whether its Report panel is offered — and again whenever the window reloads its state
  from the daemon (a reconnect, or catching up after falling behind). **A listing that fails** is shown in the panel,
  with the reason and **Try again**, which lists them again, and opens no error alert. With no pages to show, an
  empty-state failure under the header fills the card; it is announced to assistive technology, a repeated one again
  (see "Failures shown on the screen" in `docs/product/error-alerts.md`). With pages already there, the page stays
  usable and the failure is an amber warning mark right after the panel's title, named that the pages could not be
  listed; its popover holds what happened, what to do, any details and, where trying again can help, **Try again** (see
  "Failures, warnings and notes marked at their point" in `docs/product/error-alerts.md`). The panel's status region
  says it once as it appears. The failure goes once a listing succeeds; when it goes while it, or the mark's popover,
  holds keyboard focus, focus moves to the panel's first enabled control.

When the page holding keyboard focus is replaced — by paging through history or because the page was withdrawn — focus moves to
the report panel's first enabled header control, its focus ring showing only when the last input was a key (see "The
focus ring after a focus move the window makes on its own" in `docs/product/moving-focus-between-regions.md`). If a
modal dialog is open, focus stays within it instead. Replacing a page leaves focus elsewhere in the window where it is.

## Selecting and quoting report text

Right-click the page or, with focus on it, press the Menu key or `Shift+F10`. With no text selected on the page,
the menu offers only **Select all**. With text selected, it offers **Copy**, **Quote** and **Select all** in that
order. Text fields such as a table's filter keep their own editing menu and shortcuts. The selected text stays
highlighted while the menu is open, until the page is revised, as in the file viewer (see "Selecting and copying" in
`docs/product/file-viewer.md`).

- **Select all** or Cmd+A / Ctrl+A selects the current page's title and content. The panel header, pager and other
  pages stay outside the selection. Copying or quoting the whole page includes highlighted code in reading order.
- **Copy** puts the text selected when the menu opened on the clipboard.
- **Quote** puts the same text into the selected session's input as a block quote without sending it. Once the menu
  closes, a successful quote uncovers the input and moves keyboard focus there (see "Clearing what covers the
  conversation view's area" in `docs/product/right-pane-panels.md`). Quote is disabled with a reason while the
  session cannot take the quote. The format and the checks before writing are in "What Quote writes" in
  `docs/product/terminal-copy-paste-and-selection.md`.

## Every page is read-only

**A page takes no input and no submission**, the newest included. `show_page` refuses a page holding an
input field or a submitter (see "Checking a page when it is pushed" in `docs/product/report-page-components.md`), and a
page stored with a form before shows it as values to read, with nothing to press (see "Pages stored with a form" in
`docs/product/report-page-components.md`).

`submit_page` stays in the protocol and refuses every request, storing, announcing and delivering nothing: an id that
names no page with `unknown_page`, any other with `page_not_current`. A session that needs the user's answer asks it in
the Questions card (see `docs/product/questions-card.md`); one still waiting on the form of a stored page is not
told.

What changes nothing on the page works on every page: copying a block's text, sorting and filtering a table, switching
tabs, opening an embedded image and a chart's own interactions.

## What a page may contain, and what it cannot do

A page is **data, not a document**: a tree of components from the fixed catalogue in
`docs/product/report-page-components.md`, with no HTML, no styling and no script of its own anywhere in it. Octoboard
draws every component with its own interface components, so a page follows the chosen appearance (see "What follows
the choice" in `docs/product/appearance.md`), the window's keyboard and assistive-technology behavior, and, for every
word Octoboard supplies itself, the UI's language and direction (see "Language and direction in a page" in
`docs/product/report-page-components.md`). The page's own words are the session's, shown as written. The page has no
surface of its own: it sits on its card's background, its content starting 16 px from the card's edge like every
panel's (see "The window chrome and the content panel" in `docs/product/window-layout.md`).

**What a page can do is Octoboard's own interaction**, with no code of the page's involved: sorting and filtering a
table, switching tabs, copying a block's text, opening an embedded image, and a chart's tooltip, legend and zoom. A page
sends nothing.

**A page's content makes no network request**, so that a page written under prompt injection cannot carry what the
user typed out in an address:

- Markdown draws images from embedded `data:image/…` URLs. A local image attached when the page was pushed is already
  embedded. Opening the page reads no image file and requests no image address (see "Local image files" in
  `docs/product/report-page-components.md`);
- a link to an absolute web or mail address opens in the system browser only when the user clicks it, the user's own
  act; a relative link or a link to a heading is plain text;
- a chart loads and opens nothing: the chart subset leaves out every option that would (see "Charts" in
  `docs/product/report-page-components.md`).

No data leaves a page: it takes no input and no submission (see "Every page is read-only" above).

In the desktop application the window adds a second barrier underneath: it blocks non-image `http` and `https`
requests (on Windows by answering them with a 403). HTTP(S) images are allowed for Markdown documents elsewhere in the
window, so it is the page's own drawing that keeps its images to `data:image/…` URLs. Development builds also allow the local
development server's resources. If the window's block cannot be set up at launch, the window opens without it.
