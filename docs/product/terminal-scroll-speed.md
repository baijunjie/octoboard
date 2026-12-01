# Terminal scroll speed

How far the mouse wheel and the trackpad scroll a terminal, as one speed for every terminal the client shows: the
conversation views (see `docs/product/conversation-view.md`) and the Terminal panel's shell terminals (see
`docs/product/terminal-panel.md`).

## The speed and how it is changed

The speed is a multiplier, shown as a percentage. It is **100% to begin with**, and runs from **25% to 300% in steps of
25%**. It is changed only in the **Scroll speed** row of Settings' Appearance section (see "Scroll speed" in
`docs/product/settings.md`); no keyboard shortcut changes it.

A change applies at once to every terminal open in the window, without reconnecting, and a terminal opened later starts
at the speed in force.

## What the speed applies to

Vertical motion of the wheel or the trackpad over a terminal goes one of two ways, depending on the program running in
it:

- **The scrollback**, while the program does not take the wheel: the terminal's own scrollback (see "Attaching and
  scrollback" in `docs/product/terminal-output-scrollback-and-size.md`) scrolls, at the terminal's usual pace multiplied
  by the speed.
- **The program**, when it takes the wheel: while it has mouse reporting on of a kind that reports the wheel — every
  kind but X10's, which reports button presses alone — it receives wheel reports in its mouse protocol; on the alternate
  screen without such reporting it receives Up and Down arrow keys. This is how a full-screen program, such as an
  agent's full-screen view, `less` or `vim`, is scrolled.

What a program that takes the wheel is sent follows the distance moved:

- At 100%, it is sent **one line — one wheel report or one arrow key — for each line height** the wheel or the trackpad
  travels; a wheel that moves by lines counts one per line, and one that moves by pages a screen's rows per page. The
  speed multiplies that count, so at 300% three lines are sent for each line height.
- Travel short of a whole line is carried over to the next motion, so the many small movements of a trackpad add up to
  lines as they go; turning the other way drops what was carried over.
- A single motion is sent as **at most 100 lines**, however far it moved.
- Ctrl, Alt and Meta held with the wheel go with each report, as the program's mouse protocol encodes them, and do not
  change how many lines are sent.
- How far the program then scrolls for each line it receives is up to the program.

Sideways motion is not sent to a program as lines, nor, while a program takes the wheel, is motion with Shift held:
the terminal passes such a wheel event on by its own handling, which the speed does not set.

## Where the speed is kept

The speed is kept **per client**, in that client's own browser storage, as the conversation view font size is: the
daemon neither stores it nor carries it, so a desktop window and a browser tab, or two machines reaching the same daemon,
each keep their own. It is the application's rather than a daemon's, so in the desktop application every window, a
remote daemon's window included, shares it (see "One window per daemon" in `docs/product/remote-daemons.md`), and
another page of the same client open at the same time, such as a second browser tab, takes up a change as it is made. A
client whose storage has been cleared, or holds no speed or one that is not a number, is back to 100%; a stored speed
outside the range or between two steps is held to the nearest step within the range. Where storage is unavailable, a
change lasts for the current page load only.

A configuration export that includes the Appearance section carries the exporting client's speed, and an import asked to
apply that section sets it on the client that runs the import alone (see "The application settings an export carries"
and "The settings a client holds" in `docs/product/settings-in-a-configuration.md`).
