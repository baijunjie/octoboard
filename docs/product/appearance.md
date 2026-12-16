# Appearance

## Light, dark and follow the system

The window has three appearances, chosen in the Theme row of Settings' Appearance section (see "Theme"
in `docs/product/settings.md`): **Light**, **Dark** and **System**. One of the three is always current.

**The default is System**, which follows the operating system's own appearance and switches with it while
the window is open — the user does not have to come back to the control after changing the system setting.

## What follows the choice

Everything the window shows follows the chosen appearance, including:

- **The terminal.** Each appearance has its own full palette — background, foreground, selection
  and all sixteen ANSI colours — so ordinary coloured agent output stays readable on a light background as
  well as a dark one. The cursor is neutral grey in both appearances, with black text inside a block cursor, so it
  remains distinct from Codex's inverse-video selection. On top of that, in either appearance the terminal enforces a
  **minimum contrast ratio of 4.5:1** between each character and the background of its own cell — the terminal's background, a background colour
  the agent set for that cell, or the selection colour where the text is selected. A foreground colour that falls
  under it, whether the default foreground, one of the sixteen ANSI colours, the 256-colour range or a true colour, is
  shown lightened or darkened until it reaches the ratio, or as near to it as the colour can go where it cannot; colours
  that already clear it are shown unchanged. Faint text is held to half the ratio, 2.25:1, so it stays distinct from
  ordinary text. Box-drawing and block-element glyphs and most Powerline separator glyphs are exempt and keep the colour
  they were given; the Powerline branch, line-number and lock symbols are adjusted like any other character. So
  output from an agent whose own colour scheme assumes the other appearance (pale greys and blues meant for a dark
  background, for instance) stays readable rather than all but vanishing.
  A program running in a terminal that asks for the terminal's colours, or whether it is dark or light, is answered
  with the appearance of the most recently active client showing that terminal; while no client showing it has told
  its colours, with the appearance the session was launched for or the colours a client last told on any terminal,
  whichever is more recent. One that asked to be told is told when that changes (see "The colours and sizes a program
  reads" in `docs/product/terminal-queries.md`).
- **A Grok Build session's own theme**, which is picked from the appearance in force when the session is launched and
  does not follow later appearance changes while it runs (see "Grok Build's theme" in
  `docs/product/per-agent-launch-specifics.md`).
- **A console session's colour**, shown in its own sidebar row and as the binding badge on every project
  session bound to it (see "The binding badge" in `docs/product/sidebar-session-rows.md`).
  Each colour in the fixed palette of console session colours has its own light and dark value, so in either
  appearance every one still looks like its name; the swatches of the action menu's **Colour** submenu show the
  values of the appearance in force. The colour is decorative — the console session's name is always beside it, or in
  the binding badge's tooltip and its row's accessible name — so it is not held to a contrast ratio; a faint ring of
  the foreground colour round each dot and each swatch keeps the palest colours (yellow in the light appearance, gray
  in the dark one) visible.
- **The window chrome** — the top bar, which in the macOS application stands in for the window's titlebar, and the
  rail. In the macOS application it is the system's translucent sidebar material, drawn in the chosen appearance; in a
  browser it is an opaque colour of the appearance's own (see "The window chrome and the content panel" in
  `docs/product/window-layout.md`).
- **Code in a project pane's file viewer**, highlighted in a high-contrast colour scheme of its own for each appearance,
  every colour of which meets 4.5:1 against the code's background. The reading background is white in the light
  appearance; in the dark appearance it is a lighter dark surface that sets the content apart from the dimmed window
  behind the dialog. A light outer edge frames the dialog in the dark appearance. The reading background fills the
  whole code area, including space beyond the text, and a file shown as plain text sits on it too;
  a file shown as an image sits on a checkerboard drawn in the appearance's colours (see "What it shows" in
  `docs/product/file-viewer.md`). A diff there (see "Opening a change" in
  `docs/product/project-pane-git-change-viewer.md`) is highlighted in the same scheme, with added and removed lines
  tinted pale green and pale red and marked `+` and `-`, every colour meeting 4.5:1 on the tinted lines. The line
  number's cell of a changed line takes a clearly deeper fill of the same hue, its number in the code's foreground
  colour, and no rule separates the line numbers from the code. A changed word within a changed line is shown by a
  deeper fill of the same hue, its text drawn slightly nearer the foreground so that every colour still meets 4.5:1 on
  that fill. A separator of collapsed lines is a blue bar; its expanding controls are a deeper blue, and a deep blue
  with a white glyph while under the pointer or focused from the keyboard, the focused one ringed in white. A control
  that is unavailable while lines are being read keeps the resting fill. A rendered Markdown document (see `docs/product/markdown-documents.md`) sits on
  that background too, whichever Markdown style is chosen, its links underlined as well as coloured, in the link colour
  (see "The link colour" below), which meets 4.5:1 on it in either appearance. A diagram in that document is drawn in
  the same ink and paper as the highlighted code.
- **A console's default avatar**, whose fills have their own light and dark values (see "Avatar" in
  `docs/product/consoles.md`).
- **The native window's own appearance** in the macOS application — the window's close, minimise and zoom buttons,
  the sheets attached to the window, and anything else the system draws for the window. Choosing System hands the
  window's appearance back to the operating system rather than pinning it to whatever System resolved to at that
  moment, so it keeps following a live system change too. It is that window's alone (see "Windows, menus and the
  system" below). A client with no native window, such as the UI opened in a browser, has nothing native to match and
  ignores this.
- **A report page**, every component of which is Octoboard's own and drawn in the chosen appearance: its code, diff
  and copyable blocks on the code highlighting scheme's own surface, and its charts in a palette stepped for each
  appearance (see `docs/product/report-page-components.md`). A page carries no colours of its own.

## Accent colour

The window's accent colour is independent of its light or dark appearance. Choosing a swatch (see "Accent colour" in
`docs/product/settings.md`) immediately updates primary buttons, selected items and links, including links already
visible in a terminal. The terminal's ANSI colours stay the same.

The swatches keep the same shades in both appearances. Solid accent fills match the swatches except for **Black** in
the dark appearance, where a primary button has a light fill and dark text. **Blue** is the default, including when
the stored colour is missing or unrecognised. Each window remembers its choice alongside the theme (see "One copy per
window" in `docs/product/settings-the-client-keeps.md`).

## The link colour

Every link Octoboard draws is in one **link colour**: a link in the interface itself, a link in a rendered Markdown
document — a file viewer's, or an agent's reply in a session's history — and a link in a session's or a shell
terminal's output. It is the text shade of the accent colour, with its own value in each appearance, and it meets
4.5:1 on each of those backgrounds in either appearance.

How a launch avoids showing the window before the appearance has been applied is described under
"Starting up" in `docs/product/application-lifecycle.md`.

## Windows, menus and the system

In the desktop application each window shows the appearance its own copy of the choice names (see "One copy per
window" in `docs/product/settings-the-client-keeps.md`), so a remote daemon's window can be dark beside a light main
window. What the system draws for a window follows that window's appearance alone: in the macOS application a window on
Light or Dark is pinned to it, and a window on System follows the system's appearance, whatever the other windows are
on. The save and open dialogs of a configuration export and import are attached to the window that opened them, on
macOS as a sheet, so they are drawn in that window's appearance.

What belongs to no window follows the system's appearance in the macOS application, whatever the windows are on: the
application's menus in the menu bar, and the menu bar icon's menu, whose pictures — the status glyphs and the quota
bars — are drawn in the appearance the menu is drawn in (see "The icon's menu" in `docs/product/menu-bar-icon.md`). On
Windows the notification-area flyout follows the main window's appearance (see "The notification-area icon on Windows"
in `docs/product/menu-bar-icon.md`).

## Where the choice is stored

The choice is one of the settings the client keeps for itself, in its own browser storage, and in the desktop
application each window keeps its own (see `docs/product/settings-the-client-keeps.md`). The daemon does not store it.
A client tells the daemon only what the choice has resolved to, in two ways: light or dark, sent with a request that
launches a session, used for that launch alone and never written to disk, so that a Grok Build session's theme matches
the terminal (see "Grok Build's theme" in `docs/product/per-agent-launch-specifics.md`) and so that it counts towards
the colours the session's terminal answers queries with; and the terminal's colours, sent by each attached terminal to
answer the programs that ask for them, of which the daemon keeps those most recently sent by any client, in its
database across restarts, for terminals none of whose own clients has sent any (see "The colours and sizes a program
reads" in `docs/product/terminal-queries.md`).

So the choice itself does not travel between clients, nor between the desktop application's windows; a client whose
storage has been cleared is back to System. A configuration export that includes the Appearance section carries the
theme and accent colour of the window or tab it is made from. An import asked to apply that section sets them in the
window or tab that runs the import (see "The settings a client holds" in `docs/product/settings-in-a-configuration.md`).
