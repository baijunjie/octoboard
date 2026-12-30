# Right pane panels

The window's right pane (see "What the right pane shows" in `docs/product/window-layout.md`) is a **stack of panels**
arranged in columns of at most two cards. Each **panel** is a card of its own, of one **kind**, and which kinds there
are depends on the pane's owner:

| Owner | Kinds |
|---|---|
| A project | **Report**, the **report panel**: the pages the selected project session pushed, only while it has some (see "A project session's Report panel" below and `docs/product/report-panel.md`); **Terminal**, the **Terminal panel**: the project's shell terminals as tabs (see `docs/product/terminal-panel.md`); **Files**, the **Files panel**: the project's files and its repository's changes (see `docs/product/project-pane.md`); **Processes**, the **Processes panel**: the background processes of the project's sessions and the project's own (see `docs/product/processes-panel.md`) |
| A hub session | **Report**, the **report panel**: the pages the hub session pushed (see `docs/product/report-panel.md`); **Terminal**, the **Terminal panel**: the shell terminals of the session's workspace; **Processes**, the **Processes panel**: the hub session's background processes (see `docs/product/processes-panel.md`) |
| The current workspace, while nothing else owns the pane (see "What the right pane shows" in `docs/product/window-layout.md`) | **Terminal**, the **Terminal panel**: the workspace's shell terminals |

A project's Terminal, Files and Processes panels are the project's own, the same whichever of its sessions is selected;
its Report panel is the selected project session's own. A workspace's terminals are the same in the Terminal
panel of each of its hub sessions and in the workspace's own.

**Above 768 px the right pane docks beside the conversation view by default when there is room.** Its separate top bar toggle
switches all open cards between docked and floating as a group when docking is available. With insufficient room the
group floats automatically without changing the stored choice or taking width from the conversation view (see "Docking capacity"
in `docs/product/pane-docking.md`). At **768 px and below**, one panel floats at a time (see "At 768 px and below: one
panel floats over the conversation view" below).

The panel toggles and each card's Close panel control decide which cards are open. With none open the pane takes no
width and stays hidden until a panel is opened. A docked Report or Terminal panel can be maximized over the
conversation view's area (see "Maximizing a panel" below). A session's unanswered questions are not a panel of the
pane: they show in the Questions card at the top of the conversation view (see "Where the card shows" in
`docs/product/questions-card.md`).

How wide the right pane is and how it is resized is in "Pane widths" and "Resizing the sidebar and the right pane"
in `docs/product/pane-docking.md`.

## The panel cards

The right pane has **no frame or surface of its own**: it is its cards. Each card looks exactly like the sidebar's
floating card (see "A hidden pane floats in on hover" in `docs/product/pane-docking.md`): rounded corners, the hairline
edge, the light card shadow and the sidebar's background, docked and floating alike, the report panel's
card included. Above 768 px the cards keep **8
px** from the top bar, from the window's end edge and from its bottom (or the connection banner), and **10 px** from
each other. A floating group also keeps an **8 px** gap on its conversation view side, holding its width grip. Docked cards add
no spacing beyond the conversation view's existing **14 px** gutter. The right pane's width grip sits outside the
cards' inner edge (see "Resizing the sidebar and the right pane" in `docs/product/pane-docking.md`). The gaps between cards
hold their resize grips (see "Resizing panels" below). At
768 px and below the gaps are in "At 768 px and below: one panel floats over the conversation view" below.
What shows around and between the cards is the conversation view's area, in the conversation view's own background, so the cards read
as lying on the content. A single
panel in a column takes that column's full height. Columns divide the pane's chosen total width, with a 10 px gap
between them; their widths start equal and can be adjusted in that gap (see "Resizing panels" below). Changing their
proportion does not change the pane's total width.

A panel is never shorter than **120 px**.

## A panel's header

Every panel starts with a **header**, laid out as the sidebar's floating card's header is, with the same inset, title
size and weight, and icon buttons. Header heights and alignment are in "The window chrome and the content panel" in
`docs/product/window-layout.md`. It holds, from its leading side:

- the panel's **title** — the project's name for the Files panel, "Processes" for the Processes panel, "Terminal" for
  the Terminal panel, "Report" for the report panel;
- whatever the kind puts beside its title — the report panel's pager, page time and badges (see "Paging through the
  history" in `docs/product/report-panel.md`);
- the kind's own icon buttons, at the trailing side;
- in the Report and Terminal panels' headers, **Maximize panel**, or **Restore panel size** while it is maximized, there
  whenever the panel is docked, alone or not, and not while the whole group floats or while it floats alone at
  768 px and below (see "Maximizing a panel" below); Files and Processes have neither;
- **Close panel** (see "Opening and closing panels" below).

All the header's icon buttons, the kind's own and Maximize panel and Close panel alike, are evenly spaced.

The title is at most 160 px wide; a longer one fades out, with its full text as its tooltip while it is cut (see
"Names too long for their space" in `docs/product/labels-and-tooltips.md`).

In the Files panel, the header holds only the project's name, the mark of a listing that was cut short (see "Rows and
the keyboard" in `docs/product/project-pane.md`), Refresh and Close panel, at every width. Its Files and Changes tabs and
its other icon buttons occupy a separate row below the header (see "Opening a project's files" in `docs/product/project-pane.md`).

In the Terminal panel, the header holds its title, with only Maximize panel or Restore panel size when offered and
Close panel on the same row. Its tabs, New terminal and the shown terminal's actions menu occupy a separate row below
the header (see "Tabs" in `docs/product/terminal-panel.md`). In the report panel, with one column at least 320 px wide
or while maximized, the page's time gives way while the pager, the badges, the title and the trailing buttons keep their
width.

With two columns, or a single-column card area narrower than **320 px**, the cards' titles can shrink and fade so
their headers fit the narrower cards. The report pager, with the page's time and badges, and the kind's own icon
buttons scroll horizontally in separate areas when needed; the page's time still shortens first. Maximize panel / Restore panel size and Close panel keep their width outside those
scrolling areas. Scrolling or moving keyboard focus reveals controls beyond the edges; the fades disappear while a
control in that area has keyboard focus. The Files and Terminal panels keep their tabs on their separate rows.

Pressing a header button with the mouse leaves keyboard focus where it was.

The pane's 16 px horizontal inset (see "The window chrome and the content panel" in `docs/product/window-layout.md`)
is measured from the card's edge.

## Opening and closing panels

What follows is how panels open and close in a window wider than 768 px; at 768 px and below see "At 768 px and below:
one panel floats over the conversation view" below.

- **Each kind is in its owner's stack at most once.**
- **Panels are arranged in a fixed order of kinds**, whatever order they were opened in: Report, Terminal,
  Files, Processes. Closing a panel repacks the remaining cards in this order. For the column that stays in place
  when a panel is maximized, see "Maximizing a panel" below.
- **Close panel** takes a panel out of the stack. Each remaining pair shares its column's height in proportion to its
  height weights; a panel alone fills its column.
- **Closing the last panel hides the right pane**, at once; when it was docked, the conversation view takes its width back.
- **Open panel** in a project's action menu opens the chosen panel in the project's stack, and so puts the pane on
  screen; a maximized panel stays maximized (see "Opening a panel from a project's action menu" below).
- An opening panel receives an equal height weight among the open panels; the others keep their relative weights. Each
  column divides its own height using the weights of the panels in that column.

The group layout depends on how many panels remain and the width available for their cards:

- **One panel** fills the pane's height.
- **Two panels** normally sit side by side, each full height, when the pane's card area has room for two **260 px** columns and
  their **10 px** gap: **530 px** in total. Below that width they stack top to bottom in one column. This is the card
  area's width after the pane's outer gaps. A pair left together in its own column stays stacked as described below.
- **Three panels** use two columns: the first panel fills the leading column's height, and the other two stack top to
  bottom in the trailing column.
- **Four panels** use two columns of two: Report above Terminal in the leading column, Files above Processes in the
  trailing column.

With three or four cards the pane is at least **546 px** wide, including two 260 px columns, the 10 px column gap
and two 8 px outer gaps. When opening or closing panels adds or removes a column, the pane adjusts its total width
to keep the surviving cards at their displayed column width, within the pane's current minimum and maximum (see
"Resizing the sidebar and the right pane" in `docs/product/pane-docking.md`). Opening a third panel beside two stacked
cards adds width for the new column. Opening it beside two side-by-side cards keeps the pane's total width.

**With three panels, closing the leading panel leaves the trailing column in place.** Its two cards keep their
displayed width and relative heights, even if they were side by side before the third panel opened or could fit
side by side in the surviving column. When docked, the conversation view takes back the space the closed column
occupied. For example, closing Report leaves Files above Processes. The pair stays stacked when Report reopens
maximized and when the window returns from the single floating panel at 768 px and below. Manually resizing or
resetting the pane's total width lets the available width determine the layout again.

If cards from unequal-width columns combine into one column, the first surviving kind in the fixed order determines
the width to keep. The same adjustment applies when switching sessions or projects adds or removes a column and at
least one panel kind remains on screen.

Closing one of two side-by-side cards keeps the surviving card's width; reopening the same card restores the pair's
previous total width and column widths, within the current limits. Two stacked cards return stacked instead. The
pair's width is no longer restored after manually resizing or resetting the pane, a change to the remembered width
preference, closing all cards or changing the owner.

These automatic adjustments do not replace the remembered total-width preference. Resizing the window can temporarily
limit the adjusted width; widening it restores that width as space permits. Manually resizing or resetting the pane's
total width replaces the automatic adjustment, and reloading uses the remembered preference. While a panel is maximized,
the pane keeps its normal width allocation for Restore and follows "Maximizing a panel" below.

The leading column is on the left in a left-to-right language and on the right in a right-to-left language. Panels
alone in a column take its full height; a pair divides its column using its height weights. Resizing the pane can
switch two panels between side by side and stacked without restarting their content or discarding their weights.

In docked mode, opening the first panel at its normal size shows the pane at once and takes its width from the
conversation view, which is resized (see "The character grid and its size" in `docs/product/terminal-output-scrollback-and-size.md`).

## The panel toggles in the top bar

At the top bar's end there is **one toggle per kind of the current owner's panels**, in their stacking order: the Report toggle (only while the selected project session's Report
panel is offered, see "A project session's Report panel" below), the Terminal, Files and Processes toggles while a project
owns the right pane, the Report, Terminal and Processes toggles while a hub session does, the Terminal toggle alone
while the current workspace does, and none while nothing owns it (see "The top bar" in `docs/product/window-layout.md`).

| Toggle | Icon | Label while its panel is not on screen | Label while it is |
|---|---|---|---|
| Report | a document | Show report panel | Hide report panel |
| Terminal | a terminal window with a prompt | Show terminal panel | Hide terminal panel |
| Files | a closed folder | Show files panel | Hide files panel |
| Processes | a square with a pulse line across it | Show processes panel | Hide processes panel |

- **The label says what pressing it will do**, and is also its tooltip. When the Report toggle carries a badge,
  its label includes the unseen page count (see "Unseen pages on the Report toggle" in `docs/product/report-panel.md`).
- **The icon stays the same whatever the state.** A toggle whose panel is on screen is drawn with the pressed fill, the
  same fill the rail's Scheduled tasks or Remote devices button has while its page shows, which it keeps under the
  pointer and while pressed.
- It tells assistive technology whether its panel is expanded: expanded while the panel is on screen.
- **In the iOS app**, Report has its own button whenever the panel is available. It comes after **Terminal size**
  when that button is present, before the other panel buttons or **More**. Report never appears in **More**.
  On iPhone and in iPad windows under 680 points, **More** lists the other available panels by name, including
  Terminal without a shell. A panel opens as a page over the session. Back closes it and returns VoiceOver focus
  to the Report button for Report or to **More** for the other panels.
  Larger iPad windows allow one active panel with the sidebar shown or hidden. Whether the panel sits beside
  the session or fills its column, it has its own toolbar. The button at the start hides the panel. The title
  is centered, with the panel's actions at the end. In Files, search and the actions menu sit above the
  **Files** and **Changes** selector. If you opened the panel from a session, hiding it with its button
  returns VoiceOver focus to the session's button for that panel or to **More** if the button is in the menu.
  When the session is beside the panel, its Report button can also close Report. For the other panels,
  **More** marks the open panel with a checkmark. Choosing it closes the panel.
  See "The device list" in `docs/product/remote-devices-in-the-ios-app.md` for the iPad columns and how Questions covers the session.

A panel counts as **on screen** while docked, maximized, in a revealed floating group, or floating alone at 768 px and
below. Cards in a hidden floating group are not on screen.

While docked, pressing a toggle:

- **while its panel is not open** opens it. Report opens maximized (see "Maximizing a panel" below). Terminal also
  starts a shell when its project or workspace has none (see "Starting a terminal" in `docs/product/terminal-panel.md`).
- **while its panel is on screen** closes it, a maximized panel included, and closing the last panel hides the pane.

While the whole group floats, pressing a panel toggle opens a closed card and reveals the group. **If the group is
already revealed and that card is open, pressing its toggle closes that card**; the other cards stay revealed, or
closing the last card hides the group. If the group is hidden but the card is still open in its remembered stack,
activating its toggle only reveals the group; a further activation while revealed closes the card. This also applies
to keyboard activation. The toggle's label and tooltip offer to hide a card while it is visible and to show it
otherwise; its pressed and expanded states follow that same visibility. Close panel in the card also closes it.
Leaving or Escape hides the floating group without closing its cards.

At 768 px and below pressing a toggle floats its panel over the conversation view, or
closes it while it is the one floating (see "At 768 px and below: one panel floats over the conversation view" below).

Pressing a panel toggle leaves keyboard focus where it was, as every control in the top bar does (see "Pressing the
chrome's controls" in `docs/product/window-layout.md`), except that at 768 px and below a panel it floats takes focus.

## Opening a panel from a project's action menu

**Open panel** is a submenu of a project's action menu — on its row and by right-clicking it (see "Project rows" in
`docs/product/sidebar-project-rows.md`), in its focus mode's header, and on its heading in a hub session's focus
mode (see `docs/product/focus-mode.md`). It holds **Terminal**, then **Files**, then **Processes**, each drawn with its
toggle's icon; the Report panel is not offered there. The submenu's own icon, a window with a panel at its side, is
mirrored under a right-to-left language (see "What is mirrored" in `docs/product/right-to-left-layout.md`).

- **An entry is left out while its panel of that project is on screen** (see "The panel toggles in the top bar" above),
  and offered otherwise — in particular whenever the
  right pane belongs to another owner, or that panel is closed. With every entry left out, the submenu is left out.
- **Choosing an entry** gives the right pane to the project (see "What the right pane shows" in
  `docs/product/window-layout.md`) and opens that panel in the project's stack, as pressing its toggle while the panel
  is not open does: showing the docked pane or revealing its floating group, with a docked maximized panel staying
  maximized; at 768 px and below it floats the panel over the conversation view instead (see "At 768 px and below: one panel
  floats over the conversation view" below). It selects, starts and resumes no session.
- **Files** shows the Files panel in its Files mode (see "Opening a project's files" in `docs/product/project-pane.md`).
- **Processes** lists the processes of all the project's sessions and its project processes, with the session filter
  empty even while a session of the project is selected (see "The session filter" in `docs/product/processes-panel.md`).
- **Terminal** starts a shell only when the project has none, as the toggle does (see "Starting a terminal" in
  `docs/product/terminal-panel.md`).

## Floating a panel in

Above **768 px**, the right pane has a group toggle before its individual panel toggles in the top bar.

- **When the right group can dock**, the toggle switches between docking the whole group and floating it over the
  conversation view. The choice is remembered per client and independently of which cards are open. Floating immediately reveals
  any open cards; docking keeps the open cards and returns their width to the row. Its icon distinguishes docked and
  floating, and its label describes the action it will take.
- **When the right group cannot dock**, it floats automatically. The group toggle only reveals it, including when
  pressed repeatedly, and never changes the docking preference. With no open cards it leaves the group hidden. Its
  label offers to show the panels.
- **Hover entry and dismissal** follow "A hidden pane floats in on hover" in `docs/product/pane-docking.md`: the group
  icon and individual panel icons reveal the open floating group immediately; the 48 px end-edge strip reveals it
  after 200 ms. Hovering a closed panel's icon reveals only the cards already open in that group. No hover entry
  operates while the group is docked, at 768 px and below, or on a device whose primary input cannot hover.
- **All open cards float together**, using their usual columns, gaps and height proportions, with no dimmed layer and no
  change to the conversation view's size. Their contents stay alive while the group is hidden. The total-width handle,
  column-width handle and the height handles between stacked cards remain usable. A resize drag keeps the group visible,
  and the total-width handle follows the same viewport cap as the group. Floating cards offer no Maximize panel control;
  a remembered maximization is shown restored while the group floats and returns on docking.
- **With no open cards**, the group stays hidden. Hovering its group icon, a panel icon or the end-edge strip opens
  nothing. In docked mode, including an empty column or one folded under a maximized panel, hover opens nothing either.
  Pressing a panel's toggle opens that panel normally.
- **Closing the last open card** dismisses the floating group. It stays hidden until a panel is opened explicitly.
  Revealing one side hides the other floating side.

## At 768 px and below: one panel floats over the conversation view

At **768 px and below**, including a portrait iPad at exactly 768 px, the right pane's open panel **floats over the
conversation view**, the conversation view taking the content panel's whole width under it. The boundary is the same whichever
panels are open. Above it the panes dock or float as a group according to their space needs (see "Docking capacity" in
`docs/product/pane-docking.md`).

- **One panel at a time.** Opening a panel — its toggle, Open panel in a project's action menu (see "Opening a panel
  from a project's action menu" above), a folder row's Terminal (see "Starting a terminal" in
  `docs/product/terminal-panel.md`) — closes the one floating before it. The toggle of the floating panel is drawn
  pressed and reads "Hide …"; every other toggle reads "Show …". Pressing the floating panel's
  toggle closes it. Opening the Terminal panel for a project or workspace with no shell starts one, as it does docked (see
  "Starting a terminal" in `docs/product/terminal-panel.md`).
- **How it is drawn**: the panel's own card at the right pane's chosen width, capped to what the content panel leaves
  beside a **dimmed strip** of the conversation view, with a **4 px** gap all round the card, from the top bar, the window's end
  edge, its bottom (or the connection banner) and the strip. It has no width handle and no Maximize panel. The strip is
  on the side away from the window's end, reaching the window's start edge, the rail not being in the row there (see "At
  768 px and below: the rail comes in with the sidebar" in `docs/product/sidebar-drawer.md`); it is **48 px** wide, or
  **24 px** when the window — for the website's embedded preview, the preview frame — is narrower than 390 px.
- **How it comes and goes**: the card fades in while sliding in from the window's end edge by **40 px**, and fades out
  while sliding back towards it, over 240 ms with the easing of a pane floating in on hover (see "A hidden pane floats
  in on hover" in `docs/product/pane-docking.md`); under a right-to-left language the end edge is the window's left.
  Opening another panel in its place plays the entrance again for the new panel. The dimmed strip fades in and out with
  the card over the same 240 ms. While they fade out, neither the card nor the strip takes presses, and the card takes
  no keyboard focus. Where the system asks for reduced motion both appear and go at once.
- **Opening or closing it never resizes the conversation view**, and the conversation view has no minimum width here, so the row never
  scrolls sideways.
- **It closes** on Close panel in its header, on its toggle, on a press on the dimmed strip or in the card's 4 px gap,
  on a touch swipe (see `docs/product/touch-swipes.md`), when what covers the conversation view's area is cleared (see "Clearing
  what covers the conversation view's area" below), and on `Escape`, which does not reach the running agent. In a field holding
  text `Escape` only clears the field first, and inside a shell terminal of the Terminal panel it goes to
  the shell and leaves the panel open.
- **While it is shown the conversation view under it cannot be used**, with the pointer or the keyboard, and is not an `F6`
  stop (see "Moving focus between regions with F6" in `docs/product/moving-focus-between-regions.md`). Opening a panel
  moves keyboard focus into it, where `F6` would land in it — opened by a tap, where no on-screen keyboard is raised
  instead (see "Focus after a tap" in `docs/product/moving-focus-between-regions.md`). Closing it while it holds focus,
  or the window crossing 768 px with focus left on nothing, hands focus to the conversation view, or to the top bar's first
  enabled control where the conversation view takes none: no session selected and no creation action in its place, or after a
  tap.
- **The floating sidebar and a panel floating over the conversation view are never on screen together.** Opening the sidebar
  overlay closes the floating panel, for every kind of owner, and no panel floats while the sidebar overlay is open.
  Selecting a session in the sidebar overlay closes the sidebar overlay, showing the session's conversation view with no panel
  over it. Opening a panel closes the sidebar overlay.
- **The stacks are left as they are.** Nothing done at 768 px and below opens, closes, resizes or restores a panel in
  the remembered stacks (see "What is remembered" below). Widening the window to more than 768 px shows the stack
  exactly as it was; a remembered maximization is used again when the pane docks. Narrowing the window to 768 px or
  less, a load included, floats the panel last on screen while it is still open in the stack, otherwise the first open
  panel in stacking order, and nothing when none is open; with the sidebar overlay open it floats nothing. Each kind of
  owner keeps its own floating panel, as it keeps its own stack.
- **The panel last on screen** is kept per kind of owner, in this window only: the panel last opened, docked or
  floating, or the panel last floating over the conversation view when it was closed or opening the sidebar overlay closed it.
  Besides narrowing the window, a touch swipe brings it back (see `docs/product/touch-swipes.md`).

## Resizing panels

**Column widths.** Whenever a docked or floating group has two columns, a full-height resize handle sits in their gap,
including while another panel is maximized. It changes the columns' relative widths within the pane, leaving the pane's
total width and the conversation view's size unchanged. Its accessible name identifies it as resizing the panel columns,
and its hover tooltip says "Resize".

- **Dragging** moves the boundary between the columns.
- **Double-clicking** restores equal widths.
- It is reachable with Tab. Left and Right move the boundary in their physical directions, by **16 px**, or **64 px**
  with Shift held. Home makes the leading column as narrow as possible; End makes it as wide as possible. The leading
  column is on the left in a left-to-right language and on the right in a right-to-left language.
- Each column keeps at least **260 px**, measured after subtracting the gap from the available card width. Shrinking
  the group clamps the displayed widths without changing the chosen proportion; widening it restores that proportion
  when there is room.
- Its pointer target is **24 px** wide, centred on the gap. Pressing it with the mouse leaves keyboard focus where it
  was, and the resize cursor stays visible throughout the drag.

The chosen proportion starts at **50:50**. It is kept when the layout temporarily has one column, when all panels
close, and when a panel is maximized or restored. How the choice is remembered across sessions is in "What is
remembered" below.

**Panel heights.** Between the two panels sharing a column, in the gap that separates them, is a **resize handle**,
drawn as a grip like the right pane's width handle (see "Resizing the sidebar and the right pane" in
`docs/product/pane-docking.md`), with the same "Resize" tooltip. It moves only the boundary between that pair: the pair
keeps its combined height, neither panel goes under 120 px, and the other panels and the stack's own height stay as they
are, so **resizing panels never resizes the conversation view**. Its name says which pair it resizes, naming both panels' kinds,
upper one first. Each column's pair is resized independently, whether the group is docked or floating. No panel-height
resize handle is shown while a panel is maximized; restoring it brings those handles back.

- **Dragging** it moves the boundary.
- **Double-clicking** it gives the pair an even split of their combined height.
- It is reachable with Tab and is then operated from the keyboard: Down makes the upper panel taller and Up shorter,
  by 16 px, by 64 px with Shift held; Home makes the upper panel as short as it can be and End as tall. The handle is
  not mirrored under a right-to-left language.
- Its pointer target is **24 px** tall, centred on the gap, so it reaches 7 px into the cards on either side.
- Pressing it with the mouse does not take keyboard focus off the conversation view, and while it is dragged the pointer shows
  the resize cursor wherever it is.

## Maximizing a panel

The Report and Terminal panels can be maximized, from **Maximize panel** in their headers (see "A panel's header"
above), while docked, alone or beside other panels. Only one panel is maximized at a time. Maximizing the other puts
its predecessor back in the docked layout.

Above 768 px, **opening a closed Report panel from the top bar maximizes it**, even after restoring and closing it.
If Terminal was maximized, it returns to the docked pane beside Report. When the group floats above 768 px, the
maximization takes effect on docking. Revealing a group with Report already open preserves its size.

The Report panel also maximizes when a page arrives while no report is in view
(see "Pages that maximize the panel" in `docs/product/report-panel.md`).

**Maximized, the card leaves the docked layout and covers the conversation view's area** — or what stands in
its place, the archive view included. The other panels remain visible.

- The card is inset **8 px** from the outer edges of that area and keeps the same **10 px** gap as the other cards where it
  meets the docked panels. The gaps show the conversation view's background, and nothing of what it covers shows through.
  The covered area cannot be used, with the pointer or the keyboard, while it is covered.
- **The sidebar keeps its own state**, docked, hidden or floating. Its floating card comes up above the maximized
  card as usual.
- **When one of two columns empties**, the maximized panel takes the space it leaves. This happens when a card
  alone in its column is maximized or when the only card in a column closes beside an already maximized panel.
  Reopening the closed card brings its column back. The other column keeps its displayed width as space permits.
  Two cards in it stay stacked even if they could fit side by side. Closing and reopening one of them keeps the
  column in place, as does returning from a floating layout. Resizing or resetting the pane's width, changing
  owners, closing the whole column or adding a different card ends this arrangement.
- **The other open panels stay docked** and otherwise follow "Opening and closing panels" above. They keep their
  height weights and chosen column proportion. Their height handles are hidden until Restore. The column-width
  handle remains while two columns are docked, and the pane's width handle stays with the docked panels.
- **With no other panel open, the docked pane folds away**: the conversation view's area, and the maximized card over it, reach
  the window's end edge, and the pane's width handle goes with it.
- **Opening another panel** brings the docked pane back. The new panel sits beside the maximized card unless it is
  Report, which takes the maximized position as described above. Hovering the toggle leaves the panel closed.

If keyboard focus was in the conversation view's area when Maximize panel is pressed, it moves into the maximized panel first,
where `F6` would land in it (see "Moving focus between regions with F6" in
`docs/product/moving-focus-between-regions.md`). While the card covers the conversation view's area, keyboard focus that would be
handed to the conversation view — a panel holding focus closing, a floating pane or the floating sidebar going — goes there
in the maximized panel instead.

**Restore panel size** in its header puts the card back in the docked layout, with the height weights preserved.
Maximizing or restoring does not restart its content: a terminal keeps its connections. `Escape` never restores it.
The panel is also restored:

- when it is closed, from its header or its toggle, after which keyboard focus that was in it goes to the conversation
  view;
- when the right pane passes to a different kind of owner (among a project, a hub session and the current
  workspace), or to no owner;
- when what covers the conversation view's area is cleared, for an archive view or a quote (see "Clearing what covers the
  conversation view's area" below). Going Back or Forward to a place without an archive view does not by itself restore it;
- once, when a new question set arrives for the selected session while its Questions card is on screen (see "Where the
  card shows" in `docs/product/questions-card.md`).

Maximization stays in effect between owners of the same kind: a maximized Terminal panel shows the new project's or
workspace's tabs, and a maximized Report panel shows the newly selected session's pages while its Report panel is
available and open. A Terminal panel also stays maximized when its last tab is closed, showing its empty state (see
"Starting a terminal" in `docs/product/terminal-panel.md`).

Which panel is maximized is not remembered: a reload shows the panels docked.

## Clearing what covers the conversation view's area

Two things clear what of the right pane covers the conversation view's area, so that what is asked for there shows:

- an archive view opened — View all in a project's "View archive" submenu, say — or arrived at by Back or Forward (see
  "The archive view" in `docs/product/archive-view.md`);
- a successful Quote in the file viewer or the Find in files preview (see "Selecting and copying" in
  `docs/product/file-viewer.md`) or on a report page (see "Selecting and quoting report text" in
  `docs/product/report-panel.md`).

What is cleared depends on the layout as it stands, and nothing else changes:

- **docked**: a maximized panel is restored (see "Maximizing a panel" above);
- **a right group floating above 768 px**: a group floated in on hover is sent away; a remembered maximization is left
  as it is and returns on docking (see "Floating a panel in" above);
- **at 768 px and below**: the panel floating over the conversation view is closed, and the remembered stacks are left as they
  are (see "At 768 px and below: one panel floats over the conversation view" above).

**The Questions card** is not part of the right pane, but a successful Quote from one of the places above, made while the
message composer shows, also collapses the card when it covers the composer's editor. The answers entered are kept, and
the banner expands the card again (see "Expanded and collapsed" in `docs/product/questions-card.md`). Opening an archive
view does not collapse it.

## A project session's Report panel

While a project owns the right pane and one of its project sessions is selected, the project's stack can carry that
session's **Report panel**, showing the pages it pushed (see `docs/product/report-panel.md`); only a project coordinator
pushes pages. With no project session of that project selected, the stack has no Report panel.

- **It is offered only while the session has pages**, or while listing them failed, so that its failure card can say why
  and offer Try again (see "Paging through the history" in `docs/product/report-panel.md`). Its pages are listed when
  the session is selected; until that listing answers, a session not known to have pages has neither the panel nor the
  Report toggle. When the window reloads its state from the daemon, the last answer for the session stands until the new
  listing answers, so the panel and its toggle do not go and come back.
- While it is not offered, it has no toggle in the top bar and is not in the stack: the Terminal, Files and Processes
  toggles are the only ones, and the pane is on screen only while one of those panels is open.
- **A page pushed** to a session with none brings the panel and its toggle in, opened and maximized whether or not the
  user had closed it for that session (see "Pages that maximize the panel" in `docs/product/report-panel.md`).
- **When the session's last page is deleted** (see "Withdrawing pages" in `docs/product/report-panel.md`), the panel and
  its toggle go at once, docked or floating, and the pane goes too when that was its only open panel. An open Report
  card in a floating group goes with them. Keyboard focus held in the panel or on the toggle is handed to the conversation
  view, as when a panel holding focus closes (see "Panels and keyboard focus" below).
- **At 768 px and below**, a Report panel floating over the conversation view that went because its pages were deleted does not
  float back by itself when a page is pushed later: only its toggle comes back, and pressing it floats the panel again.
- **The iOS app** offers a project session's Report panel by the same rules. A new page can open Report
  automatically while that session stays selected if Report can open beside it and no panel or expanded Questions
  occupies that space. Closing Report for the session prevents it from opening automatically until you reopen it.
  Selecting a session whose pages arrived earlier opens nothing.

## Switching owners under an open panel

When the right pane passes from one project to another while a Files panel is on screen, docked or floating in, or to an
owner whose Terminal panel shows other terminals — another project's or another workspace's, or a workspace's in place of a
project's or the reverse — while a Terminal panel is on screen, that panel's header and content fade in where they
stand, with no sideways movement in either reading direction; the card keeps its width and position throughout. Only a
card already on screen as the owner changes plays it: a panel that docks, floats in or is opened — a panel the new owner
has open that the old one did not, or the window starting, say — plays none, and nor does a panel opened beside another
after a switch. Moving between sessions of the same project, between owners whose Terminal panel shows the same
workspace's terminals (two hub sessions of one workspace, or a hub session and the workspace's view with no session
selected), changing views or refreshing play none either; such a Terminal panel stays as it is (see "Tabs" in
`docs/product/terminal-panel.md`). The report and Processes panels play none. The system's Reduce motion setting
disables it.

## A panel coming forward

A panel card **announces itself** as it comes forward with a frame in the focus ring's colour drawn just inside its
edge, which holds for a moment and then fades away, over about **1.4 seconds** in all. The frame is only drawn: it takes
no presses, is not seen by assistive technology, and moves no keyboard focus. Where the system asks for reduced motion
it is not drawn. A card flashes:

- **when it comes on screen**: by its toggle, from Open panel in a project's action menu, by a touch swipe, the panels
  that open by themselves — a Report panel the agent's page opens (see "Pages that maximize the panel" in
  `docs/product/report-panel.md`) — and the panels another owner has open as it takes the pane, where they were not on screen before;
- **on every explicit request to show it**, even when it is already open and showing the same: Open panel in a
  project's action menu, pressing a row of the rail's Processes popover (see "The rows" in
  `docs/product/processes-on-the-rail.md`), and a folder row's Terminal (see "Starting a terminal" in
  `docs/product/terminal-panel.md`). Where the request also moves the pane to another owner, the panels that stay on
  screen do not flash with it.

Nothing else flashes a card. In particular, a card that stays on screen while what it shows changes plays none: the
Files panel passing to another project, the Terminal panel to other terminals, the Report panel to another session's
pages, the Processes panel to another owner or followed session. What is open as the
window starts, until the daemon's first state has arrived and the selected session's pages are known, is shown as it is;
and the window crossing 768 px, docking or floating the group, a group floating in on hover or being revealed,
maximizing or restoring a panel, resizing, and closing a panel play none.

## What is remembered

**Per kind of owner, per client**, in that client's own browser storage, as the right pane's width is (see "Resizing
the sidebar and the right pane" in `docs/product/pane-docking.md`): which panels are open, each one's height weight
within its column, and the chosen column-width proportion, so the stack comes back as it was after a reload or a
restart. Without that storage they last until the page is reloaded.

There are three stacks, one for projects, one for hub sessions and one for workspaces owning the pane with nothing
else: every project shares the first, every hub session the second and every workspace the third, so passing the
right pane to another project keeps the open panels, their heights and which panel is maximized, and passing it to
another hub session, or to another workspace, keeps its panels, heights and maximization. Until the user changes it,
the Files panel is open and the Processes and Terminal panels closed in the projects' stack, and the report panel is
open and the Terminal and Processes panels closed in the hub sessions' stack, so the right pane is shown; in the
workspaces' stack the Terminal panel is closed, so the pane is not shown but its toggle is. A stored stack that cannot be
read counts as that default. Which panel floats over the conversation view at 768 px and below is not part of the
stacks and is not remembered. A right pane the user had hidden with the earlier pane toggle of Octoboard starts with no
panel open in the projects' and hub sessions' stacks.

**Whether a project session's Report panel is open is kept per session**, not in the projects' stack: it is open by
default, and closing it is remembered for that session alone, so another session of the project still has its own
open. The window keeps the closes of the 200 sessions closed most recently; a session dropped from that list has its
Report panel open again. They are kept in the same browser storage as the stacks.

## Panels and keyboard focus

Each panel is a **named region** — the Files panel named for the project's files, the Processes panel "Processes", the
Terminal panel for the project's or the workspace's terminals (see `docs/product/terminal-panel.md`), the report panel
"Report" — and each is a stop of its own in the `F6` cycle, in stacking order
(Report, Terminal, Files, Processes), except that a maximized panel comes first (see "Moving focus
between regions with F6" in `docs/product/moving-focus-between-regions.md`). Cards in a revealed floating group and a
panel floating alone at 768 px and below are stops; a hidden group is skipped.

**Closing a panel that holds keyboard focus hands focus to the conversation view** — or, where the conversation view cannot take it,
where it goes instead (see "With no session selected" in `docs/product/conversation-view-with-no-session-selected.md`).
So does the right pane going while its width handle holds focus, a project session's Report panel going with its last
page while it holds focus, and a panel toggle going from the top bar while it holds focus (see "A project session's
Report panel" above). Where focus inside the pane goes when the pane's owner changes is in "What the right pane shows"
in `docs/product/window-layout.md`.
