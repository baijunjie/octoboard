# Actions that open on the daemon's machine

Some actions make the daemon open something on the machine it runs on: the file manager, a file's default application,
the system terminal, a system picker. Whatever they open appears on that machine's screen, so they are offered only
where that screen is in front of the user. This document says which actions those are and which windows offer them;
what each action does is in its own feature's doc.

## Which actions

- **The project menu's File manager and System terminal**, under Open in, in every placement of the project menu (see
  `docs/product/sidebar-project-rows.md` and `docs/product/project-terminal.md`).
- **A project pane row's File manager and Default application**, under Open in (see "A row's actions" in
  `docs/product/project-pane.md`). A folder row's **Terminal** is not one of them: it starts a shell terminal in
  Octoboard's own Terminal panel and is offered in every window.
- **The file viewer's File manager and Default application** in its header, and **Open in default application** on the
  stand-in of a file it cannot display or finds too large (see "The header" and "What it shows" in
  `docs/product/file-viewer.md`).
- **In a terminal, a path link's Open in** — File manager and Default application in the editing menu — **and a click
  that opens a folder in the file manager** (see "File paths" in `docs/product/terminal-links.md`).
- **The system's directory picker** behind Browse (see "Browsing directories" in `docs/product/projects.md`) and **the
  system's dialogs** behind the Import dialog's Choose a folder and Choose a zip archive (see "The Import dialog" in
  `docs/product/skills-and-plugins-settings.md`).

## Where they are offered

**Only in the desktop application's own window on its local daemon.** Everywhere else they are left out:

- **In any browser**, whatever address it reaches the daemon at. A browser at a loopback address (`127.0.0.1`,
  `localhost`, `[::1]`) is no exception: that address may be an SSH forward to a daemon on another machine, as with the
  server form (see `docs/product/server-form.md`), the desktop application's browser access (see "Allow browser access"
  in `docs/product/remote-access-settings.md`) and a remote daemon opened in the browser (see "Opening a remote daemon
  in the browser" in `docs/product/remote-daemons.md`), and a page cannot tell such a forward from a browser on the
  daemon's own machine. So a browser that does run on the daemon's machine goes without them too.
- **In a remote window of the desktop application**, whose daemon is another machine's (see "The remote window" in
  `docs/product/remote-daemons.md`).

What a window without them has instead:

- the file viewer offers **Download and open** in a remote window, opening a copy of the file on this computer (see
  "Download and open" in `docs/product/file-viewer.md`); a browser offers nothing in their place;
- a terminal's file link opens in the file viewer as in every window, and a folder is a link only when it lies in the
  project and has a README or index file to show there (see "File paths" in `docs/product/terminal-links.md`);
- Browse, and the Import dialog's Choose a folder, use the daemon's own directory listing instead of the system's
  picker (see "Browsing directories" in `docs/product/projects.md` and "The Import dialog" in
  `docs/product/skills-and-plugins-settings.md`), and the Import dialog has no Choose a zip archive;
- where an Open in submenu has nothing left in it, it is left out as well.
