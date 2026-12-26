# Empty states

Wherever a view, a list or a panel has nothing to show — no rows to list, no session selected, nothing to compare,
nothing left to draw — it puts an **empty state** in the content's place rather than leaving the area blank. Every one
of them takes one of two forms, a full panel or a compact row, so the same kind of nothing reads the same wherever it
turns up; a submenu with nothing to list says so with an item of its own (see "A submenu with nothing to list"
below). A region that is still loading says so in a shape of its own instead, described where it appears. A whole
subject that could not be loaded takes the full panel's shape too, as an empty-state failure (see "Failures shown on
the screen" in `docs/product/error-alerts.md`).

This is only the shape the empty states share. Which state a view shows, and in what words, is described where that
view is.

## The full panel

The form an empty state takes wherever it fills an area of its own, centred in it:

- **a glyph** on a round muted field, saying what kind of nothing this is.
- **a heading** naming what is missing, worded as a short title carrying no punctuation at all, a comma inside it
  included: a title that needs one is a sentence, and what follows the comma belongs in the line under it. It is drawn
  a step larger than the line under it and in the full-strength text colour, where that line is smaller and muted, so
  the panel leads with the title and the line under it reads as secondary.
- **a line under the heading**, where there is more to say than the title. It is either a whole sentence saying what
  the heading leaves out — where what is missing comes from, or what to do about it — or a bare fact about the subject
  itself, such as the size of a file that cannot be drawn, or the size before and after for a change between two of
  them, which is not a sentence at all. A state whose title says all there is to say carries no such line.
- **a button**, where there is something to do about the state, named by that action and sometimes carrying a glyph of
  its own. It uses the secondary button style unless the view makes it the primary action.
- **a second action**, where there is another way out of the state worth offering beside the first. It uses the
  secondary button style. The actions sit beside each other in a centred row and wrap onto another line when there is
  not enough width. The welcome screen's two actions are described in "What the welcome screen shows" in
  `docs/product/welcome-screen.md`.
- **an action that reaches something outside the window**, a link in the shape of a secondary button with the
  external-link glyph. **Report issue** is one, on the screens for a daemon that could not start, for a daemon of
  another version and for a UI that failed: it follows the recovery where there is one, and is otherwise the row's only action (see "The window chrome
  and the content panel" in `docs/product/window-layout.md`). A link that is a step the button then retries comes
  before the button instead: **Download Git**, before **Try again**, on the project pane's Git mode failure for a
  missing Git (see "The repository and its worktrees" in `docs/product/project-pane-git-mode.md`).

The heading is a heading for assistive technology as well, so the panel shows in the outline of the view it fills, at
the level of the heading naming whatever the panel stands in for: the two then read as one thing rather than the panel
opening a section of its own. A panel filling a pane or a dialog is at the level of that pane's or dialog's own title.
Text too long for the panel's width wraps; nothing is cut.

Pressing the button with the mouse never takes keyboard focus of itself: whatever the action opens or starts is what
places focus. Where a region decides keyboard focus or its place in the `F6` cycle by whether the panel it holds has a
button to put focus on, that is said where the region is described (see "With no session selected" and "A
workspace with nothing in it" in `docs/product/conversation-view-with-no-session-selected.md`).

## The compact row

A list nested inside another — the sidebar's sections in either normal or focus mode, the sessions under an expanded
project, the trusted folders in Settings — puts a single **empty row** in its rows' place instead: a glyph and the
message on one line, in the padding of the rows it stands among and as tall as one of the sidebar's rows, with no
explaining line under it. A message too long for the row wraps rather than being cut. The message is not a heading, so
a row adds nothing to the outline of the view it sits in, unlike a full panel.

Where there is one thing to do about the list being empty, **the whole row is the button** that does it, and a press
anywhere in the row does that one thing. Such a row:

- is **named by its visible message followed by its action** for assistive technology — "No projects yet", then "Add
  project" — so that saying the words on screen reaches it by voice;
- carries the action's name alone as its **tooltip**, on mouse hover and on keyboard focus.

A row with nothing to do about it is not a button and carries no tooltip.

Where an empty sidebar list and the main pane are both visible, the sidebar keeps this compact form and the main
pane carries the full panel with the next action for its current scope. A list inside the sidebar does not become a
second full panel merely because focus mode gives it more room.

## A submenu with nothing to list

A submenu that has nothing to list — no sessions to transfer a queued message to, no possible owners under **Bind
to**, no archived sessions under **View archive**, no local branches under **Switch branch** — holds a single disabled
item saying so rather than being empty. The item carries the empty-data glyph, an inbox, rather than repeating the
glyph of the entry that opened the submenu.

## A state another region already announces

Where the region around an empty state already tells assistive technology what the state is, the panel itself is
hidden from assistive technology, so the state is not read twice; it is then on screen for the eye alone. Such a state
carries **neither action**, the first button nor the second: a button inside a subtree hidden from assistive
technology is still reachable by Tab, yet arrives there with no name and no role, so it would be a stop nothing
accounts for. A state with something to do about it is therefore never one of these.

## The same state said in one sentence

Where a state does not stand in for content — the content is shown all the same, with a notice saying what the state
is, or the panel is hidden and a region around it speaks for it — the state is said as **one whole sentence** instead
of a title with a line under it. That sentence is worded on its own rather than being the title and the line run
together. The states this holds for are named where they appear (see "What it shows" and "When the open change
changes" in `docs/product/project-pane-git-change-viewer.md`).
