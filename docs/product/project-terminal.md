# Opening a project terminal

**System terminal** under **Open in** in a project's action menu opens the system terminal at that project's directory,
on the machine the daemon runs on. It is offered only in the desktop application's own window on its local daemon, not
in a browser or in a remote window (see "Where they are offered" in
`docs/product/actions-that-open-on-the-daemons-machine.md`). There it is offered for every project, including one
that is not a git repository and one whose git status has not arrived yet. That menu is on the project's row, on the focused project's header, and on a project's heading in a console session's focus mode; a right-click opens
it too (see "Project rows" in `docs/product/sidebar-project-rows.md`). Choosing it closes the menu at once. No notice is
raised when the terminal has been opened. A failure is an error alert titled that the project could not be opened in
the system terminal, worded from the refusal below.

The terminal is not part of Octoboard's window. The request finishes once the terminal has been asked to open, not when
the user closes it, and quitting Octoboard or the daemon does not close it. The shells the daemon itself runs for a
project or a console, shown in the window's Terminal panel, are a different thing (see `docs/product/shell-terminals.md`
and `docs/product/terminal-panel.md`).

## Which terminal opens

The working directory is the project's directory.

On macOS, Octoboard asks Terminal.app to open that directory, through `/usr/bin/open -a Terminal --` followed by the
directory. Terminal.app starts a shell there. Octoboard does not choose whether that is a new window or a tab; that
is Terminal.app's own. The request finishes when `open` returns, which is when Terminal.app has accepted the
directory. If `open` has not returned within 15 seconds, the request fails.

On Linux there is no single system terminal. The programs below are looked up in the user's login-shell `PATH`, not
in whatever the daemon process itself can see. The first one that is found is started, and it is given the directory:

- `gnome-terminal`, with `--working-directory`
- `konsole`, with `--workdir`
- `xfce4-terminal`, with `--working-directory`
- `mate-terminal`, with `--working-directory`
- `kitty`, with `--directory`
- `alacritty`, with `--working-directory`
- `wezterm`, with `start --cwd`
- `foot`, with `--working-directory`

When none of those is found, `x-terminal-emulator` is used if it is found, and otherwise `xterm`. Those two are not
given the directory as an argument: they inherit it as their own working directory. The request finishes once that
process has been started, not when its window is on screen.

On Windows, Octoboard starts Windows Terminal (`wt.exe`) in the directory when it is found on the `PATH` of the user's
environment (see "The launch environment" in `docs/product/launching-agents.md`), and otherwise opens a new console
window of `cmd.exe` in the directory. Either is handed the directory as its working directory, never on its command
line, so a directory whose name holds characters those programs read specially (`;`, `&`, `^`, parentheses) opens all
the same. Whether Windows Terminal opens a new window or a tab in one already open is its own setting. The request
finishes once that process has been started. A project on a network share named by a UNC path (`\\server\share\...`)
opens in Windows Terminal at that path; `cmd.exe` does not take a UNC path as its working
directory, so the fallback's window starts in the Windows directory instead.

Any other operating system has no system terminal Octoboard opens.

## Refusals

The open is refused with `terminal_unavailable`, and the error alert, titled as above, says the system terminal could
not be opened, with the reason under its **Error details** and a remedy that asks to check that a terminal application
is installed and can be opened, when:

- the project directory does not exist, or is not a directory;
- on macOS or Linux, the project path is not valid Unicode;
- the operating system is not macOS, Linux or Windows;
- on Linux, none of the programs in "Which terminal opens" is found;
- on Linux, the login shell's environment could not be read — this is not reported as a missing emulator;
- the launch itself fails, including, on macOS, `open` not returning within 15 seconds.

A project that no longer exists is refused with `unknown_project`. Nothing is opened in either case.
