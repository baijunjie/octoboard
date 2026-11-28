# The console switcher

This is how the console the sidebar shows (see `docs/product/sidebar.md`) is picked.

The consoles are switched from the top of the rail, at the window's left edge (see "The rail" in
`docs/product/window-layout.md`): one avatar per console (see "Avatar" in `docs/product/consoles.md`), in
the order the consoles were created, followed by **New console**. Each avatar is **24 px**, centred in its round 32 px
button as a glyph is in the rail's other buttons. The console the sidebar shows is the **current console**; its button
is drawn with a filled circle behind the avatar, the same circle and fill as the rail's current page button (see "The
rail" in `docs/product/window-layout.md`), and it is announced as the current one. Any other avatar's button takes the chrome's
hover and pressed fills (see "Pressing the chrome's controls" in `docs/product/window-layout.md`). (A sidebar floating
in to preview another console is the one exception, see "Previewing a console from the rail" below.) Pressing another avatar makes
that console the current one, its view fading in (see "How the sidebar's view changes" in `docs/product/sidebar.md`);
pressing it with the mouse leaves keyboard focus where it was. A console created from this window — by the rail's New
console or the welcome screen's (see `docs/product/welcome-screen.md`) — becomes the current one as soon as it appears;
one created from another client is only added to the rail.

An avatar's button carries a **badge at its top end corner**, where the rail's other counts sit, summarising the
console's sessions, its console sessions included:

| The console's sessions | Badge |
|---|---|
| At least one is waiting for the user | A contrasting waving hand on an orange disc |
| Otherwise, at least one is not archived | How many of them are not archived, on a green disc; past 99, "99+" |
| None is left unarchived | No badge |

The count includes every shown status, whatever the session is doing. The hand waves as its status glyph does (see
"Status glyphs" in `docs/product/session-statuses.md`); where the system asks for reduced motion, it stays still. The
badge extends outside the button, with enough space around each avatar to keep it complete at the scrolling column's
edge.

The avatar's badge is decorative and has no tooltip or accessible name of its own. **The avatar's tooltip
counts the console's unarchived sessions by their shown status**, including both project and console sessions. The
console's name sits above a divider and a two-column list: muted status labels on the left and right-aligned counts,
with no icons or coloured badges. Only statuses with a nonzero count appear. Every shown status is counted, including
starting, switching account, reconnecting, child sessions working and working in background, as the badge's count
does. A session queued for an account switch in this window counts as switching account, as its row shows it (see
"Which status a session shows" in `docs/product/session-statuses.md`). Each session counts once, in its own shown
status.

The avatar's accessible name carries the console's name and the same status counts as one phrase, using the status
wording shared across the application; the tooltip does not repeat it as an accessible description. With no
unarchived sessions, both contain only the console's name. When that tooltip opens, and why a mouse user with the
docked sidebar hidden does not get to read it, is in "Tooltips on icon-only controls" in
`docs/product/labels-and-tooltips.md`.

**Right-clicking** (or Control-clicking) an avatar opens that console's action menu at the pointer, the same menu as
the sidebar's header carries (see "The console header" in `docs/product/sidebar.md`). It does not switch to the console.

**The current console is remembered per client**, in that client's own browser storage, as the panes' widths are
(see "Resizing the sidebar and the right pane" in `docs/product/pane-docking.md`). A remembered console that no
longer exists falls back to the first console. Switching console switches the conversation view's area and the right pane with
it (see "What switching console shows" below). Selecting a session anywhere switches the sidebar to that session's
console (see "Selecting a session" in `docs/product/sidebar.md`).

## What switching console shows

Making another console the current one — pressing its avatar, a press inside the floating sidebar while it previews
that console (see "Previewing a console from the rail" below), or a console created from this window appearing —
switches the whole window to that console, not only the sidebar:

- **The conversation view's area shows the session last selected in that console**, the way Back and Forward show a place: an
  interrupted session is shown without being resumed, and an archived one is shown still archived, not reopened (see
  "Selecting a session" in `docs/product/sidebar.md` for what selecting does instead). With no session remembered for
  the console, or with the remembered one no longer existing, nothing is selected, and the conversation view's area shows its
  empty state for that console (see "With no session selected" in
  `docs/product/conversation-view-with-no-session-selected.md`); a console just created always shows that.
- **The right pane goes to that session's own owner** — a console session with its report panel, a project session's
  project with its Files panel — and with nothing selected to the console itself, with its Terminal panel (see "What the
  right pane shows" in `docs/product/window-layout.md`).
- **Focus mode is left**, and an **open archive view closes**.

**The session last selected in each console is remembered per window, in memory only**: whichever way the session
was selected (a row, a menu, Back and Forward, a session this window opened, and so on), it becomes the one shown the
next time its console is switched to. It is not stored, so reloading the window or restarting the application forgets
it, and every client has its own.

Selecting a session of another console — from a menu, the rail's waiting count or the menu bar icon's menu — also
makes its console the current one, but shows **the session chosen**, not the one remembered for that console; Back and
Forward moving to a place in another console likewise show that place's own session, or none.

## Previewing a console from the rail

Above 768 px, while the sidebar floats automatically or its docked column is hidden, resting the mouse on a console's
avatar floats the sidebar in showing **that** console — when it comes up, how it looks and when it goes away are in "A
hidden pane floats in on hover" in `docs/product/pane-docking.md`. The sidebar's toggle in the top bar floats it in as
well, but always showing the **current** console, so that way in is never a preview: a pointer moving from an avatar
onto the toggle puts the floating card back on the current console. For any console other than the current one, resting
on its avatar is a **preview**:

- It shows the console's own view — the header, its console sessions and its projects — never a focus mode, which
  belongs to the current console only. Resting on the current console's avatar shows the sidebar as it is, focus mode
  included. Moving from one avatar to another fades the new console's view in, as switching console does.
- **Hovering changes nothing**: the current console, its mark on the rail, the remembered console and the window's
  history all stay as they were.
- **A press anywhere inside the floating sidebar**, with any mouse button, makes the previewed console the current one,
  and the press then goes on to do what it does there — select a row, open a menu, start a dialog. Pressing the avatar
  itself makes it current too, as always. Such a press closes an open archive view at once, but the conversation view's area and
  the right pane change only **once the press has ended**, and to what the press chose itself where it chose something:
  a session the press selected is shown, with its own pane; otherwise the console's remembered session is shown as
  described in "What switching console shows" above. A press that only gave the right pane to something, as Open panel
  in a project's action menu does, still brings the remembered session into the conversation view's area, and the right pane
  keeps what the press gave it. In the window's history the console change together with the press's selection, or with
  the remembered session shown at its end, counts as one visit (see "What counts as a place" in
  `docs/product/navigation-history.md`).
- When the sidebar can dock, showing it for good with its toggle while it previews a console shows the current
  console, not the one the card was previewing. The card goes away and the column eases open; see "Hiding the sidebar"
  and "A hidden pane floats in on hover" in `docs/product/pane-docking.md`.

## In the iOS app

The iOS app has no rail: the consoles are switched from the top of the sidebar, where the current console's avatar and
name open a menu. A narrow iPad sidebar keeps the avatar and chevron and shows the name in the menu. Both the toolbar and the menu show each console's saved image, cropped to fill a rounded
square. Transparent areas stay clear here and in the form preview. Only a missing or unreadable image falls back
to the initial on the accent color. The toolbar avatar shows an
orange hand or a white count on solid dark green at its top trailing corner. The menu lists every console in the
order they were created, followed by **New console**. Each item shows the avatar and the console's name followed
by the localized number of unarchived project and console sessions in parentheses, including
zero and "99+" past 99. Only "Waiting for you" uses a second line when applicable. VoiceOver reads the status with
the count. The system check separately marks the selected console. While a session of any other console
waits for the user, an orange dot follows the menu's chevron, and VoiceOver reads that with the current console's name.
The switcher has no tooltip, and its accessible name does not count statuses.
