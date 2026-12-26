# Terminal panel

The **Terminal panel** is a kind of panel in the right pane's stack (see `docs/product/right-pane-panels.md`) that
shows the shell terminals of a project or of a workspace — the plain login shells the daemon runs for one of them (see
`docs/product/shell-terminals.md`) — as **tabs**, one tab per terminal. Which terminals it shows follows the right
pane's owner (see the table of owners and their kinds in `docs/product/right-pane-panels.md`):

- **a project**: that project's terminals, whichever of its sessions is selected, and also while none is;
- **a hub session**: the terminals of the session's workspace;
- **the current workspace**, which owns the right pane while nothing else does (see "What the right pane shows" in
  `docs/product/window-layout.md`): that workspace's terminals.

A workspace's Terminal panel works as a project's does, with the differences this doc names. It is **closed** until the
user opens it; its place among other panels follows "Opening and closing panels" in
`docs/product/right-pane-panels.md`.

Its header's title is "Terminal" (see "A panel's header" in `docs/product/right-pane-panels.md`); for assistive
technology the panel is a region named for the project's terminals, or for the workspace's, naming it as a workspace.

## Starting a terminal

**A shell is started only when the user asks for one**:

- **opening the Terminal panel with its toggle** in the top bar while its project or workspace has no terminal (see "The
  panel toggles in the top bar" in `docs/product/right-pane-panels.md`);
- **Terminal under Open panel** in a project's action menu while the project has no terminal, which opens the panel as
  its toggle does (see "Opening a panel from a project's action menu" in `docs/product/right-pane-panels.md`);
- **New terminal**, the "+" button on the tab row below the panel's header;
- **New terminal** in the panel's empty state;
- **Terminal under Open in on a folder's row** in the project pane (see "A row's actions" in
  `docs/product/project-pane.md`), which opens the project's Terminal panel too, as Open panel would.

Open panel and a folder's row are a project's alone. Nothing else starts one. While the project or workspace has no
terminal and none is being started, the panel shows the empty state "No terminals", with a line saying a terminal runs
the user's own shell for the project — for a workspace, for the workspace, in the user's home folder — and a **New
terminal** button. That is what a Terminal card floating in shows, what an open Terminal panel shows after a reload or
after the right pane passes to an owner whose project or workspace has no terminal, and what is left when the last tab
is closed: the panel stays open, and stays maximized if it was (see "Maximizing a panel" in
`docs/product/right-pane-panels.md`).

**While the first terminal of the project or workspace is being started**, the panel shows the grey spinner with
"Starting terminal…" in place of the empty state, and assistive technology is told so. Opening the panel or pressing
New terminal meanwhile joins that start rather than starting a second shell; a folder row's Terminal never joins one,
and always starts a shell of its own. Once there is a terminal, every press of New terminal starts another; a project or
a workspace may have any number.

**A new terminal becomes the shown tab.** Started from the panel's own New terminal buttons, or from a folder's row, it
also takes keyboard focus once the panel shows it; started by the toggle or by Open panel, it takes no focus of its
own, and focus is wherever opening the panel leaves it (see "The panel toggles in the top bar" in
`docs/product/right-pane-panels.md`). A start the daemon refuses raises an error alert (see
`docs/product/error-alerts.md`) and adds no tab.

**Where a new shell starts**: a workspace's, in the user's home directory on the daemon's host, with no worktree or folder
to choose. A project's, in the project's place in the worktree whose uncommitted changes the project's Files
panel shows in its Git mode (see "The repository and its worktrees" in `docs/product/project-pane-git-mode.md`), while
that panel is in its Git mode; otherwise, and when no worktree has the Git mode's branch checked out, in the project's
own directory. What counts is how this window's Files panel last showed the project: it holds after the Files panel is
closed, until the window is reloaded. A folder row's Terminal starts the shell in that folder instead, in the place the
row's actions use (see "A row's actions" in `docs/product/project-pane.md`). What refuses a start, and the shell's
directory afterwards, is in "Starting a shell terminal" in `docs/product/shell-terminals.md`.

## Closing the panel

By default, closing the panel keeps every shell terminal. The application-wide **Close idle terminals when closing the
panel** switch in Settings' General section changes this (see that section in
`docs/product/general-settings.md`): while it is on, an explicit close also closes the idle and exited terminals of
the panel's project or workspace, without confirmation. Busy terminals are kept. The panel
closes at once; the terminals are checked and closed in the background, and any failure raises an error alert.

An explicit close is the panel header's **Close panel**, its top bar toggle or its keyboard shortcut while it closes the
panel. At 768 px and below, dismissing the Terminal panel by pressing its dimmed strip or outer gap, `Escape` where it
closes the panel, or a closing swipe also counts (see "At 768 px and below: one panel floats over the conversation view" in
`docs/product/right-pane-panels.md`). `Escape` inside the shell still goes to the shell and leaves the panel open.

Only the terminals the panel showed — those of its project or workspace — that were already present at that close are
considered. Which terminals
qualify is checked afresh under "Closing a shell terminal" in `docs/product/shell-terminals.md`. A terminal kept this
time is not closed later
when it becomes idle unless the user closes the panel again. A close removes the terminal for every client, with its
output, under the same section.

Merely hiding the floating group, switching projects, sessions or workspaces, changing the window width, opening another
panel in a narrow window, opening the sidebar overlay or opening an archive view does not close terminals.

## Tabs

The tabs sit in a separate row immediately below the panel's header, one per terminal of the project or workspace,
**oldest first**.
The row uses the panel's width, separately from the title and controls above it. The tabs occupy its leading side;
**New terminal** and then the shown terminal's actions menu stay fixed at its trailing end, outside the tabs' scrolling
area. With no terminal, the row holds only New terminal at that end.

- **Tabs are rectangular with rounded corners and equal gaps**: the first tab sits 6 px from the row's start edge, as
  far as from its top, and the tabs are 6 px apart. New terminal and the actions menu at the trailing end line up with
  the buttons of the panel's header above them. The shown tab has a soft accent fill, an accent
  border and accent-tinted text; the other tabs have a neutral background on hover.
- **A tab's name follows its terminal's title**, which follows the title the shell sets until the user renames the
  terminal (see "Terminal title" in `docs/product/shell-terminals.md`). An automatic title that is an absolute path or
  a path beginning with `~/`, optionally prefixed by a host or `user@host` followed by a colon, shows only its final
  folder name. Without that prefix, a title containing whitespace is shown unchanged. Trailing slashes are ignored,
  and `/` and `~/` show as `/` and `~`. A shortened title's tooltip shows the full title, even when its name fits.
  User-chosen names and other titles are shown unchanged. A tab whose shell has exited adds "(exited)" to its name and
  tooltip, and uses the muted colour unless it is the shown tab, which keeps its accent-tinted text. A name is at most
  160 px wide; a longer one fades out at its cut edge, with its full title as its tooltip.
- **When the tabs do not fit, the tab strip scrolls**, with scroll buttons laid over its ends (see "The edge that
  hides content fades" in `docs/product/scrolling-surfaces.md`). No room is kept for them, so the tabs do not move as
  a button appears or goes, and a button can cover the close mark of the tab at that end until the strip is scrolled.
  The shown tab is scrolled into view, stopping clear of the scroll button, as it becomes the shown tab and whenever
  the strip changes width as the panel or the row around it does. Otherwise the strip stays where the user scrolled it.
- **Pressing a tab** with the pointer shows its terminal and puts keyboard focus in it. From the keyboard the arrow
  keys move between the tabs, showing each one's terminal, and focus stays in the strip.
- **Each tab keeps its screen and its connection while it is hidden**, so going back to it shows it as it was left.

**Which tab is shown** is kept per project or workspace and per client, in that client's own browser storage, for up to
64 projects and workspaces together, the ones set longest ago forgotten first: the one last shown while that terminal is
still there, otherwise the newest.

**Terminals follow the right pane's owner.** Switching the right pane to another project, or to a session or the view
with no session selected of another workspace, shows that project's or workspace's tabs; the other shells keep running,
and coming back finds their tabs as they were. Moving between owners that show the same terminals — two hub
sessions of one workspace, or a hub session and its workspace's view with no session selected, while the Terminal
panel is open for both — leaves the panel as it is: its tabs, their screens and connections, and keyboard focus inside
it. Since the daemon owns the terminals, reloading the window, or reopening it while the daemon kept running, restores
every tab and its scrollback. Terminals started, renamed, exited or closed from another client show here as they
happen. A removed project's tabs, or a deleted workspace's, go with it.

## A terminal's actions

**Rename terminal** and **Close terminal** are offered:

- for the shown tab, in the "⋯" menu at the end of the tab row, after New terminal, there only while a tab is shown;
- for any tab, in its context menu: a right-click on the tab, or `Shift+F10` or the context-menu key with keyboard
  focus on it.

**The close mark** is always visible on every tab and closes that terminal with the pointer. It has a 24×24 px target
and "Close terminal" as its tooltip, with its own background tint on hover and a stronger tint while pressed.
Pressing it closes without showing that tab. It is for the pointer alone; from the keyboard a terminal is closed
through the menus above.

**Renaming** opens a "Rename terminal" dialog with a Name field holding the full current title, including any path
shortened in the tab. A blank name is refused under the field; the name is saved trimmed, and from then on the shell's
own titles no longer change it.

**Closing** a terminal whose shell is busy (see "Busy shells" in `docs/product/shell-terminals.md`) asks first: a
confirmation titled "Close terminal" names the terminal in its first sentence, its title set apart as a chip, and says
something is still running in the terminal and closing it ends what runs there, with a destructive Close terminal button
and Cancel. An idle running shell, or one that has exited, closes at once without asking. What closing does to the shell
and its jobs is in "Closing a shell terminal" in `docs/product/shell-terminals.md`.

- Until the daemon has ended it, the tab stays, dimmed, and stays shown if it was; Close terminal is unavailable for
  it meanwhile.
- Once it has gone, the tab after it is shown in its place, or the one before it when it was the last.
- A close the daemon refuses raises an error alert.

**Keyboard focus when a terminal goes**, whether closed here or from another client: focus that was in its terminal
moves to the terminal now shown; focus on its tab, or in that tab's open context menu, moves to the shown tab in the
strip. With no tab left, either moves into the panel (to New terminal). The control focus lands on shows its focus ring
only when the last input was a key. Focus anywhere else stays where it is.

A busy terminal's close confirmation hands focus on as it goes. After Cancel, focus goes back to where the close was
asked from. After Close terminal, when what focus would go back to has gone, focus moves to the shown tab in the strip
(to New terminal with no tab left) if the close was asked from a menu, or to the terminal now shown if it was asked with
the tab's close mark, its focus ring showing only when the last input was a key. A close the daemon refuses leaves focus
where the confirmation put it back.

## The shell terminal

The shown tab's terminal fills the panel under its tab row. It is live: keystrokes go to the shell, `Ctrl+C`, `Tab` and
`Shift+Tab` included. `F6` and `Shift+F6` never reach the shell: they move keyboard focus to another region (see
"Moving focus between regions with F6" in `docs/product/moving-focus-between-regions.md`).

The macOS editing keys follow "Typing and the mouse" in `docs/product/conversation-view.md`; the running shell or
program decides how it interprets their commands. `Shift+Enter` is not mapped as it is in the conversation view: it
sends a carriage return, the same as `Enter`.

**`Escape` goes to the shell**, also while the right pane is only floating in, so programs that need it (vim, less,
fzf) get it there too: from inside a shell terminal it does not send a floating pane away. A floating Terminal card is
then sent away with its Close panel button or by moving the pointer away. In the conversation view in the centre,
`Escape` behaves as described in "A hidden pane floats in on hover" in `docs/product/pane-docking.md`.

- **Copy, paste and select all**: the same editing menu as a session's conversation view, opened the same ways (see
  `docs/product/terminal-copy-paste-and-selection.md`), except that it pastes no image (see "Which pastes paste an
  image" in `docs/product/pasting-images.md`) and has no Quote, which a shell would run as commands. Paste is unavailable while the terminal is not connected, a
  terminal whose shell has exited or whose shell's process cannot be reached included. Selecting under mouse reporting,
  and text a program copies with OSC 52, follow the same section; a program in a tab not shown can copy too, and each
  tab's menu offers what its own program copied. An Option-click moves the shell's cursor as described in "Typing and
  the mouse" in the same doc.
- **Dropping files**: files dropped onto a shell terminal paste their paths in the desktop application's main window
  only; in a remote window and a browser a shell terminal refuses the drop (see
  `docs/product/dropping-files-onto-a-terminal.md`).
- **Answers to a program's queries**: a program in the shell gets one answer to each query it puts to its terminal,
  however many clients show the terminal, most of them answered by Octoboard whether or not a client is attached, by
  the rules of `docs/product/terminal-queries.md`.
- **Links**: web addresses and file paths in the output are links by the rules of `docs/product/terminal-links.md`, with
  the terminal's project in the place of the session's; a workspace's terminal has no project to look in, as a hub
  session has none, so absolute paths and paths under the home directory are links and relative paths are not. **A file
  opened in the file viewer from a shell terminal hands keyboard focus back to that terminal** when the viewer closes,
  while its tab is still there and shown; otherwise focus goes to the conversation view.
- **Start size**: when this window starts a shell, it measures the Terminal panel and asks for the grid the
  new terminal will be shown at, so the shell's first prompt is drawn for that width (see "Starting a shell terminal"
  in `docs/product/shell-terminals.md`). The measure keeps one column back, as it can come out a column wider than the
  terminal then fits, so the shell may start one column narrower than it is shown at and is widened by the terminal's
  first fit. When the panel is not on screen within two frames of the start, or has no size, no size is asked for and
  the shell starts at the daemon's default.
- **Size**: whatever changes the panel's size resizes the shell's terminal, and the shell is told the new size the way
  an agent is, including holding its grid size during a resize-handle drag and fitting a changed area when the drag
  ends (see "The character grid and its size" in `docs/product/terminal-output-scrollback-and-size.md`). Output
  continues during the drag. A terminal whose tab has not been shown yet tells the shell no size until it is first
  shown. While the panel is maximized and the docked sidebar's column eases open or closed, the shown terminal keeps its
  size, whatever else changes it meanwhile, and is fitted once, when the column comes to rest, as the conversation view is.
- **Drawing**: a shell terminal is drawn without GPU acceleration, so however many tabs are open none of them takes a
  graphics context from the conversation view. Its text is drawn at a fixed **12 px**, the size of the code text in the
  other panels, such as the file viewer's; it does not follow the conversation view font size, and the font size
  shortcuts change nothing while keyboard focus is in a shell terminal (see "The size and how it is changed" in
  `docs/product/terminal-font-size.md`). Its colours, and the minimum contrast its text is held to, follow the
  window's appearance as the conversation view's do (see "What follows the choice" in `docs/product/appearance.md`).

## When the shell exits

A tab whose shell has exited (see "When the shell exits on its own" in `docs/product/shell-terminals.md`) keeps its
final screen and is never reconnected. Its name reads "*title* (exited)", and while it is the shown tab a notice at the
bottom of the terminal says the shell has exited, with a **Close terminal** button, which closes it without asking.
Assistive technology is told the notice's sentence, only while the tab is shown: as the notice appears in the shown
tab, and, for a tab that had already exited, about 1.5 seconds after the tab is shown. The Close terminal button is not
part of what is said; it is reached as any other control. The tab stays until it is closed.

## Reconnecting

A running shell's terminal whose connection drops reconnects by itself, as a session's conversation view does (see "Reconnecting"
in `docs/product/conversation-view-reconnecting-and-loading.md`): with a backoff, up to five times, under a cover with the
grey spinner and a line saying it is reconnecting. Once the attempts are spent, the cover says it is disconnected,
with a **Reconnect** button offered only while the connection to the daemon is open. Pressing Reconnect starts the
attempts over and puts keyboard focus in the terminal; a tap on it leaves focus where the button's going away puts it after a tap (below). A terminal whose attempts
are spent is tried again by Reconnect, or by itself when the application re-reads the daemon's whole state on a new
connection to the daemon. Each tab reconnects on its own, shown or hidden; only the shown tab's state is told to
assistive technology, as it begins, and, for a tab already reconnecting or disconnected, about 1.5 seconds after the tab
is shown. A reconnect in the background never moves keyboard focus. Typing a dropped connection had not yet written into
the shell is reported as for a session's conversation view, naming the shell terminal (see "Reconnecting" in
`docs/product/conversation-view-reconnecting-and-loading.md`).

Keyboard focus and Reconnect:

- whatever puts focus in the panel's terminal — `F6`, a maximize — puts it on Reconnect while the button is offered,
  since the terminal keeps `Tab`;
- Reconnect appearing while keyboard focus is in that terminal takes focus; focus anywhere else is left where it is;
- Reconnect going away while it holds focus — the connection back, the shell exited — hands focus to the terminal, or,
  when the last interaction was a tap, to the panel's first control that takes no text, otherwise the top bar's, so that
  no on-screen keyboard comes up; going away because the shell's process cannot be reached, it hands focus to that cover
  (see "While the shell's process cannot be reached" below).

## While the shell's process cannot be reached

A running shell terminal whose process Octoboard cannot reach for now — its record carries `holder_link: "pending"`, as
"A holder that cannot be connected to" in `docs/product/process-holders.md` describes — keeps the state *running*, and
its tab stays as it was. Its terminal follows the same rules as a session's conversation view in that case (see "While the
session's process cannot be reached" in `docs/product/conversation-view-reconnecting-and-loading.md`): a cover at once,
over its last screen, with the grey spinner, a heading saying it is reconnecting to the terminal and a line
saying that the shell's process is still running, that input is unavailable until the connection returns and that reconnection is
automatic; no button; nothing sent to the shell and nothing kept to be sent later; no automatic reconnect attempt made
or counted; and, once the process can be reached, one attach by itself with the five attempts fresh, even where they had
been spent. Each tab goes by its own terminal's record. A shell that exits meanwhile shows its exited notice instead
(see "When the shell exits" above); a tab first shown while its shell's process could not be reached is then attached
once, for the shell's last screen.

Keyboard focus follows the conversation view's rules too: the cover is a region named by the terminal's name, as its tab
is, and described by its heading and line; focus in the shell terminal, or on a Reconnect that goes away, moves to the
cover; `F6` and a maximize land on it; when the cover goes, focus moves on only if it is still on the cover, back to the
terminal or, when the last interaction was a tap, to the panel's first control that takes no text, otherwise the top
bar's, with no focus ring; and a recovery in the background never moves focus. Assistive technology is told the cover's
heading and line once, only for the shown tab: as the cover comes while the tab is shown, or, for a tab already covered
when it is shown, after the attended wait the conversation view uses for a session shown already covered (see "While the
session's process cannot be reached" in `docs/product/conversation-view-reconnecting-and-loading.md`), dropped unsaid if
the tab is hidden, another tab is shown or the process can be reached again first; and not when keyboard focus is on the
cover at the moment it would be said. A tab hidden throughout is never told. A recovered-display announcement for the
shown tab waits until the cover is gone.

A shell terminal of a holder that a daemon start finds unreachable is not listed, and has no tab, until its process
can be reached (see "A holder that cannot be connected to" in `docs/product/process-holders.md`).

## Keyboard focus

The Terminal panel is a stop of its own in the `F6` cycle (see "Panels and keyboard focus" in
`docs/product/right-pane-panels.md`), the first among the panels while it is maximized. `F6` lands in the shown tab's
terminal, so typing reaches the shell, on its cover's Reconnect while that is offered, or on its cover while the shell's
process cannot be reached; with no tab, on New terminal on the tab row. From there `Tab` goes to the shell, so `F6` and
`Shift+F6` are the way out of a shell terminal.
