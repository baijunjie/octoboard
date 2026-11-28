# Links in terminal output

Web addresses and file paths in a session's conversation view are links; how a shell terminal of the Terminal panel follows the
same rules is in "The shell terminal" in `docs/product/terminal-panel.md`. What makes each one a link, and where it
opens, is described under "Web addresses" and "File paths" below. The iOS app, where links are tapped, differs as "In the
iOS app" below says. The rest holds for both kinds of link:

- **A link is underlined while the pointer is on it.**
- **A link is drawn in the link colour** (see "The link colour" in `docs/product/appearance.md`), the one every link in
  Octoboard takes, following the current appearance. It is shown all the time rather than only under the pointer, and
  over whatever colour the program wrote the text in, in ordinary output and an agent's full-screen interface alike. It
  covers every row the link spans and exactly the text that is the link, so text that looks like an address or a path
  but is not a link stays uncoloured.
- **A link opens with a primary-button click**, without requiring a modifier key.
- **Selecting text does not open a link**: a click that leaves a terminal selection, including dragging within a link,
  opens nothing. Other mouse buttons and a Mac's Control-click do not open a link. Right-click and a Mac's Control-click
  open the editing menu described in "The editing menu" in `docs/product/terminal-copy-paste-and-selection.md`; on a
  file path link it offers **Open in** (see "File paths" below), and it has nothing of its own for a web address.
  Opening a link does not resume an interrupted session or reopen an archived one.
- **A click that opens a link is not reported to the program** while the program has mouse reporting on: neither its
  press nor its release reaches it, so whatever the program does on a click — an agent moving its input cursor, say —
  does not happen, and its state stays as it was. A primary-button press on a link made with no other mouse button
  down is held until its release shows what it was. When the pointer moves to another cell with the button down, the
  release opens no link (a selection is left, say), or another button is pressed while it is still down, the press and
  what followed it reach the program in order, a moment later than they otherwise would, and what comes after is
  reported as usual; so a drag that starts and ends inside the same link reaches the program and opens the link as
  well. A release never seen, the button let go outside the window, drops the held press with nothing sent, at the
  next pointer move with no button down or the next press: the program never gets a press without its release. Other
  buttons, a Mac's Control-click, and a click on a link made while another button is down are reported as usual, the
  last still opening the link. A press still held when the terminal goes to another session, or to none, is dropped
  with everything up to the moment no button is down, and reaches neither session.
- **A scrollbar a full-screen program draws down the terminal's last column is no part of a row's text** — as Grok
  Build draws one when the conversation overflows its view, its thumb a `█`, its track blank cells. A block element
  (U+2580–U+259F, such as `█`, `▐`, `▕`, `▓` or `░`) alone in the terminal's last column, with a blank cell right
  before it, is read as a blank; a row the terminal wraps onto the next one is read as written, that column carrying
  its text on. So where a link is joined across rows (see "An address the program itself breaks onto the next line is
  joined" under "Web addresses" and "Rows" under "File paths"), text followed on its row only by blanks and such a
  thumb is still the last text of its row, that row does not reach the terminal's last column, a row blank but for the
  thumb is a blank row, and a table row with a thumb beside it is still a table row. Any other character in that
  column — a border such as `│`, a letter — and a block element with no blank before it are still text. The link
  covers the same cells, and opens the same target, as it would with no scrollbar.

## Web addresses

- **What is a link**: an `http` or `https` address written out as plain text, and an OSC 8 hyperlink the program emits,
  whose visible text may differ from the address it leads to. An OSC 8 hyperlink to any other scheme is not a link at
  all, and neither is a plain-text address whose host is an IP address not in its usual form (`http://127.1/`, which
  stands for `127.0.0.1`).
- **The link colour** covers plain-text addresses and the visible labels of OSC 8 hyperlinks, an address the terminal
  wraps onto the next row and an address the program itself breaks onto the next line (see below) alike.
- **Where a plain-text address ends**: at the first non-ASCII character, or at an ASCII delimiter such as whitespace, a
  quote mark, a parenthesis, a brace or an angle bracket; a trailing punctuation mark such as `.`, `,`, `:`, `!` or `?`
  is left out. So an address written straight into CJK prose stops before the full-width bracket or the words that
  follow it. An address that spells its host or path in raw non-ASCII characters is cut short at the first one, and one
  whose host starts with one (`http://例え.jp`) is not a link at all; a percent-encoded address is recognised whole. A
  host written as an IPv6 literal in brackets is part of the address, and its closing bracket may end one with no port
  or path (`http://[::1]`, `http://[::1]:3000/`). An OSC 8 hyperlink is not affected, its target being the one the
  program gives.
- **An address opens in the user's own browser** — to a new tab, in the UI opened in a browser — as a web link in a
  Markdown document does (see `docs/product/markdown-documents.md`). It opens as written, with one exception: in a
  remote window of the desktop application, an address on the remote machine's own loopback (`http://localhost:3000/`
  and the like), plain text and OSC 8 hyperlink alike, opens through a port of this computer forwarded to it (see
  "Loopback addresses of the remote machine" in `docs/product/links-and-files-in-a-remote-window.md`), and in the iOS
  app such an address of the device opens in a browser inside the app (see
  `docs/product/web-pages-on-a-device-in-the-ios-app.md`).
- **An OSC 8 hyperlink shows its real target as a tooltip** once the pointer has rested on it for the window's usual
  tooltip delay, in the terminal's own monospace font and reading left to right in every language (see "How a tooltip
  behaves" in
  `docs/product/labels-and-tooltips.md`). A plain-text address has no
  tooltip, its text being its target. The tooltip goes when the pointer leaves the link, when the terminal's view
  scrolls, and when the terminal is cleared to draw a session afresh — selecting another session, a reattach, a fresh
  paint sent to a client that fell behind the output, or an interrupted session's preview replacing the screen. It
  also closes on any key press or pointer press, including the click that opens the link. The target reaches no
  assistive technology, as none of the terminal's output does. The tooltip shows the target as the program gave it,
  also where the address opens through a forwarded port.
- **An address the program itself breaks onto the next line is joined**: when the program ends a row partway through an
  address and carries on with it on the next row — as Claude Code does with a long line of text, usually after an indent
  — the pieces are one link, which covers the rows it spans and opens the whole address; the next row's indent is no
  part of it. This holds when the piece is the last text of the line above and the next row's first non-blank text is
  made of address characters. The continuation runs to the first character that ends an address. The pieces may span
  several rows; joining stops after a piece followed by other text on its row, and once the rows joined, each counted at
  the terminal's full width, would hold more than 2048 characters.

  - **When the row above reaches the terminal's last column**, the piece takes along the next row's address characters,
    even when they form a separate word: a finished address at that column and a broken one cannot be told apart.
  - **When the row above stops short of the last column**, the piece joins only when the next row is indented — its
    first non-blank text does not start at the row's left edge, since a row at the left edge is the next thing the
    program printed, a shell prompt under the output of `printf`, not a continuation — and not even then if the next row
    starts a separate `http` or `https` address, the piece ends with an ASCII letter or digit and the next row's run of
    address characters consists entirely of ASCII letters and digits, or that run is a list item marker — marks alone,
    with no letter or digit (`-`, `+`), or a number, a single letter or a roman numeral written with i, v and x alone, in either case,
    followed by a period (`1.`, `a.`, `iv.`, `IV.`). Thus `…auto-select-` followed by `account&theme=light&lang=zh-Hans`
    joins, while `http://a.dev/x` followed by `Hans` stays separate, and so does `…lang=zh-Hans` followed by the list
    item `- Show the hint`. A break inside an ordinary word may therefore leave an address incomplete, and a piece made
    only of punctuation (a lone `/`) or shaped exactly like such a marker (`12.`, `a.`) is not joined after such a
    break; conversely, separate text that mixes letters or digits with address punctuation may be taken along. Only the
    terminal's own width counts: output the program laid out narrower than the terminal follows this rule too, however
    long its lines are.
  - **A blank next row, or one whose first non-blank character cannot belong to an address**, ends the link. A piece
    followed by other non-address text on its own row, a border among it, does not join onto a later row — except inside
    a table, below. So an address Grok Build breaks on the first row of a message, at whose right it writes the time,
    is not joined.
  - **Inside a table drawn with box-drawing borders** — rows whose text starts and ends with a vertical border (`│`, `┃`
    or `║`), as Claude Code draws a Markdown table, and as the sides of a box are drawn — each cell is taken on its own,
    as if it were a row of its own. On consecutive rows whose vertical borders stand at the same columns, a cell's piece
    joins the cell below it in the same column by the rules above, the blank after the cell's left border standing for
    an indent. A rule (`├──┼──┤`, or the table's top or bottom border), or a row whose vertical borders stand at other
    columns, ends the link, and no row outside the table joins a cell's piece.

    - **In a table of two or more columns that rules its records apart**, as Claude Code does, the rows between two
      rules, both meeting the table's outer borders, are one record. Claude Code fills a cell before it wraps its text,
      so within a record the cell's last column — before the blank that pads it from its right border — stands for the
      terminal's last one: a piece that reaches it takes the next row's address characters along, as at the terminal's
      last column — except a row that starts with `http://` or `https://`, which starts an address of its own, as a cell
      lists its addresses one to a row. A table that rules off only its header makes its whole body one record, so there
      a filled address still takes along a word on the next row, though that word belongs to the next record. A record
      spanning more rows than 2048 characters fill at the terminal's full width is treated as below, whichever of its
      rows is looked at.
    - **In a box (a single column), or a table that does not rule its records apart**, a cell is as wide as its longest
      text, which then reaches the cell's edge without being broken there, and the next row may be another record. There
      the edge is no evidence: a piece joins the next row only by the rules for a row that stops short of the last
      column. So `Docs: http://localhost:3000/api` stays apart from a `Press q to quit` below it, and an address stays
      apart from the next row's `https://…`.

    Either way, an address joined over several rows of a cell is one link that opens the whole address, in every column
    alike. It covers only the address's text in each cell, never a border, a cell's padding or another column's text;
    under the pointer, only the piece the pointer is on is underlined. A table row the terminal wrapped onto several
    rows, as after it narrowed, is still recognised as one table row, with its cells where the program drew them. The
    2048-character limit counts each cell's row at the terminal's full width, once for every row its table row spans.

  An address that runs onto the next row only because the terminal is too narrow for it is recognised whole. A line the
  terminal wrapped is taken as a whole by the rules above, whether the row after it continues the address depending on
  the line's last row — so output painted on attaching, or resized into a narrower terminal, still joins.

## File paths

A file path in the output is a link only once the machine the daemon runs on has confirmed it names a file or folder the
session may open. That machine does the checking for every client — the desktop application's main window, a browser,
the iOS app, and a remote window of the desktop application, whose daemon is another machine's — so a path is always one
of the daemon's machine; what a browser and a remote window leave out is under "In a browser and in a remote window"
below, and the iOS app leaves out the same.
Until then — for a moment after it appears — and whenever it does not, it is plain text. A path the pointer already rests on when it is confirmed
becomes a link under the pointer — underlined, and opened by a click — without the pointer having to move; when the
pointer is outside the terminal or a mouse button is held at that moment, it does so at the pointer's next move over the
terminal or the button's release there. In a terminal one row high, the pointer has to move first.

- **What is taken for a path**:
  - an absolute path, `/…`;
  - a path under the home directory: `~` followed by a separator the daemon's machine takes in its paths — `~/…`, and
    on Windows `~\…` as well — naming the home directory of the machine the daemon runs on;
  - a relative path with a directory in it: `./a`, `../a`, `src/a.ts`;
  - a file name with an extension followed by a line, or a line and a column: `a.ts:42`, `a.ts:42:7`.

  Any path may carry such a `:line` or `:line:column`; it belongs to the link, and its line is where a file opened in
  the file viewer is shown (see "Opening at a line" in `docs/product/file-viewer.md`). A path mentioned with a
  leading `@` (`@src/a.ts`) is a link without the `@`. A compiler's position in parentheses after a path
  (`src/a.ts(12,5)`, as `tsc` writes it) leaves the path alone as the link, its line used as a `:line` is. A bare file
  name with neither a directory nor a line (`README.md`) is not taken for a path, and neither is text longer than 1024
  characters.
- **Where a path starts and ends**: it starts at the beginning of a line or after a blank, a quote mark or backtick, an
  opening parenthesis, bracket, brace or angle bracket, `=`, `,`, `;`, or CJK punctuation. It ends at a blank, a quote
  mark or backtick, a parenthesis, bracket, brace or angle bracket, `|`, `\`, `^`, `*`, `?`, or full-width or CJK
  punctuation; a trailing `.`, `,`, `;`, `:`, `!` or `?` is left out. Other non-ASCII characters stay in the path
  (`/tmp/图片.png`), unlike in a web address. A path containing a space is never recognised whole, quoted or escaped.
- **What is not a path**: text containing `://` or starting with `//`, and text that runs straight into a `[` or `{`, or
  a directory ending in `/` followed by `(` — so a route pattern such as `app/[id]/page.tsx` or `app/(group)/page.tsx`
  is no link, not even its first part.
- **Rows**: a path the terminal wraps onto the next row is recognised whole and covers both rows. A path the program
  itself breaks onto the next line — as Claude Code does with a long line of text, usually after an indent — may be
  joined too:
  - A row is taken as carrying on the line above when that line reached the width the program laid it out at, its last
    text ends in a character a path may contain, and the row's first non-blank character is one as well. The line above
    reached that width when it is at least as wide as the terminal, counting the rows the terminal wrapped it onto, or
    when it is at least 40 cells wide and no line near it in the same block of text (a blank line ends a block) is
    longer — so output laid out narrower than the terminal joins, while a block of short lines, such as a listing, does
    not. The row's indent is no part of the path. Rows go on joining this way while the rows joined, each counted at the
    terminal's full width, hold no more than 1024 characters.
  - Both the joined path and the separate pieces are checked, by the rules below. When the joined path passes, it is the
    link — one link covering every row it spans, whichever piece the pointer is on — and the pieces it covers are not;
    otherwise each piece that passes is a link on its own.
  - A joined path may also start at the beginning of any row the program carried the line onto, so a word ending the row
    above (`looks right:`) is not taken into a path that starts on the row below.
  - Inside a table drawn with box-drawing borders, each cell is taken on its own, as for a web address (see "Web
    addresses" above). In a record of a table that rules its records apart, a cell's piece is joined with the cell below
    it in the same column when the piece reaches the cell's last column, before its padding, ends in a character a path
    may contain, and the cell below starts with one; the 40-cell rule and the lines around play no part. In a box, or a
    table that does not rule its records apart, no path is joined across a cell's rows. A record spanning more rows than
    20 or the rows 2048 characters fill at the terminal's full width, whichever is more, plus the rows 1024 characters
    fill, is treated as unruled. A joined path covers only its text in each cell, and its pieces are offered as links
    one by one, so only the piece under the pointer is underlined, though each opens the whole path.
- **Where a path may lead**: to any existing file or folder on the machine the daemon runs on. An absolute path, or
  one under the home directory, is taken as written.
  - Symbolic links are followed, and a path is judged by where it resolves to: inside the session's project — its
    directory and, when the project is in a git repository, its place in each worktree of that repository — inside a
    temporary directory, or anywhere else on the machine. The temporary directories are `/tmp`, `/private/tmp` and the
    daemon's own temporary directory, which covers agents' scratch space; on Windows, the daemon's temporary directory
    alone. One that is the filesystem root or holds the home directory is not taken for a temporary directory. Where
    the rules below differ between the three, it is where the path resolves to that counts.
  - A relative path is looked for in the project's directory and in each worktree's place — not in whichever directory
    the agent happens to be working in — and need not stay inside them: `../sibling/a.ts` is found where it exists. It
    is a link only when exactly one of them has it; found in several, leading to different files or folders, it is no
    link.
  - With no project to look in — a console session, a console's shell terminal, or a project whose directory cannot be
    found — a relative path is no link, while absolute paths and paths under the home directory are links wherever they
    lead.
- **Network and device places are never looked at**, since looking would make the machine the daemon runs on connect
  to another machine or reach a device. A path is no link when it lies in such a place as written — its `.` and `..`
  folded, and a relative path joined to the project's directory or worktree place — and also when a symbolic link on
  the way, wherever that link lies, leads into one: the links on the way are followed one at a time, and the place
  such a link leads to is not looked at. The places are:
  - on macOS, `/net`, `/home`, `/System/Volumes/Data/home` and `/Network/Servers`, each with everything below it,
    compared without regard to letter case;
  - on Linux, `/net` and everything below it (`/home` is an ordinary folder there);
  - on Windows, a path starting with two separators, `\` or `/` — a network share such as `\\server\share\…`, or a
    device path such as `\\.\…` or `\\?\…` — except the long form of a drive path, `\\?\C:\…`. A folder a local volume
    is mounted in is an ordinary folder, though the link it holds names that volume in a device path. A drive-relative
    spelling such as `C:foo` is no link either.

  When the project is kept on such a share, a path inside the project's directory or a worktree's place, written there
  or led there by a symbolic link, is looked at all the same. A folder above the project on the share is passed through
  on the way into the project, but is itself no link, whether written out or led to by a symbolic link.
- **Anything that is neither a file nor a folder** is never a link.
- **No file is ever opened on the host by a click**, whatever its type and wherever it lies: the system's default
  application for a file may run it, so every file a path link leads to only ever opens in the file viewer (see
  "Opened from the terminal" in `docs/product/file-viewer.md`). A file reaches its default application only by the
  user's own choice of **Default application**, under Open in (below) or in the file viewer.
- **What the system could launch rather than show is never opened on the host** — neither a folder by a click, nor a
  file by Default application:
  - a file with an executable bit;
  - a path any part of which has one of these extensions, compared without regard to case — so an application bundle
    and everything inside it as well. The parts that count are those below the project's directory or worktree place
    for a path in the project, those below the temporary directory for one in a temporary directory, and every folder
    from the top of the file system (on Windows, the drive or share) for one anywhere else, so anything inside an
    `.app` anywhere on the machine. The extensions: `app`, `appex`, `bundle`, `framework`, `plugin`, `kext`, `xpc`,
    `prefpane`, `saver`, `workflow`, `action`, `command`, `tool`, `terminal`, `term`, `scpt`, `scptd`, `pkg`, `mpkg`, `dmg`, `jar`, `sh`, `bash`, `zsh`, `csh`, `tcsh`, `ksh`, `fish`, `desktop`, `webloc`,
    `inetloc`, `fileloc`, `afploc`, `ftploc`, `mailloc`, `newsloc`, `atloc`, `nslloc`, `url`, `mobileconfig` and
    `shortcut`;
  - a file — not a folder — whose own name has one of these extensions, which an interpreter or installer handles,
    compared without regard to case: `py`, `pyw`, `pyc`, `pyo`, `pyz`, `pl`, `rb`, `php`, `ps1`, `vbs`, `vbe`, `wsf`,
    `wsh`, `jse`, `hta`, `jnlp`, `exe`, `msi`, `msp`, `bat`, `cmd`, `com`, `scr`, `cpl`, `pif`, `reg`, `appimage`,
    `run`, `bin`, `deb`, `rpm`, `flatpak`, `flatpakref`, `flatpakrepo` and `snap`. A folder so named (`github.com`) is
    an ordinary folder;
  - on Windows, a file — not a folder — whose own name has one of these extensions, which Windows' shell launches or
    acts on when it opens one, compared without regard to case: `lnk`, `appref-ms`, `application`, `settingcontent-ms`,
    `library-ms`, `search-ms`, `scf`, `appx`, `msix`, `appinstaller`, `chm`, `wsc`, `sct`, `inf`, `diagcab`, `iso`,
    `img`, `vhd`, `vhdx`, `js`, `msc`, `ws`, `vb`, `xll`, `website`, `gadget`, `msh`, `msh1`, `msh2`, `mshxml`,
    `msh1xml`, `msh2xml`, `ps1xml`, `ps2xml`, `psc1`, `psc2`, `hlp`, `mst`, `shb`, `shs`, `ade`, `adp`, `mde`, `ins`,
    `isp` and `vsmacros`. On any other system these are ordinary files;
  - on macOS, a folder the system treats as a package, such as an `.xcodeproj` or a `.playground`, even one no list
    above names — and a folder whose name has an extension when its type cannot be told. This is decided only as the
    folder is about to be opened on the host, so such a folder is still a link, and a click that would open it in the
    file manager is refused.

  A folder of this kind, a macOS package apart, is no link at all, wherever it lies. A file of this kind is a link like
  any other file, opening in the file viewer, and Open in offers it File manager alone.
- **Inside a temporary directory**, which other users can write to, the file or folder and every folder from the
  temporary directory down to it must also belong to the user the daemon runs as and be closed to writes by its group
  and by others. A file of a project kept inside a temporary directory is a link without passing this rule, since a
  click only opens it in the file viewer; Default application opens it only when it passes. A folder of such a
  project, however its path is written, must pass this rule all the same.
- **A click** on a file opens it in Octoboard's file viewer, at the path's line, wherever it lies; how the viewer then
  behaves, and how it says that a file can no longer be read, is in "Opened from the terminal" in
  `docs/product/file-viewer.md`. A click on a folder inside the project opens the folder's README or index file in the
  file viewer instead, when it has one the viewer can show; which file that is, and when and how the folder opens in
  the file manager instead, is in the same section. Any other folder — one outside the project, or a project folder
  that opens in the file manager by that section's rules — opens in the file manager on the machine the daemon runs on.
  A line given with a folder's path plays no part. A path link has no tooltip. A folder is checked again by the
  rules above as it is opened on the host, and one that no longer passes them is not opened. Every error alert a click
  raises is titled that the path could not be opened; which of them carry a remedy is in "Recovery and unexpected
  errors" in `docs/product/error-alerts.md`. The system failing to open the folder raises one. One where nothing is any
  more — deleted, moved or renamed since it was checked, a file now where a folder on the way should be, or a symbolic
  link leading nowhere or round in a loop — raises one saying it does not exist any more, wherever it was written. Any
  other that no longer passes them is refused with one whose sentence says why:
  - a relative path is found in more than one of the places it is looked for;
  - it is something the system would run;
  - inside a temporary directory, it can be changed by other users of the machine;
  - it is not a file or folder;
  - Octoboard is not allowed to read it, or a directory on the way to it;
  - it could not be read for another reason, the system's own text then under **Error details**;
  - the machine the daemon runs on did not answer the look at it in time, or an earlier look at its place is still
    stalled (see "How long a check or a click may take" below): that it did not respond in time, so it is not opened,
    with nothing under Error details. It is a known failure, not an unexpected error;
  - for any other reason — a network or device path among them, written so or led to by a symbolic link, or a relative
    path with no project to look in — or one the window does not know, only that it cannot be opened from a link.
- **Open in**, in the editing menu a right-click on a path link opens, is the submenu a row of the project pane has
  under the same name, with the same items, glyphs and order (see "A row's actions" in `docs/product/project-pane.md`):
  **File manager**, then, for a file, **Default application**. A folder's holds File manager alone. Both act on the
  machine the daemon runs on. A line given with the path plays no part in either, and success says nothing.
  - **File manager** shows the path in the file manager, whatever a click would do with it, and launches nothing: a
    file is selected in its folder, a folder is opened, and on macOS a folder the system treats as a package is selected
    in its containing folder. A symbolic link the path ends in is selected by its own name in its folder, not followed,
    as File manager in the project pane does, whether it leads to a file or a folder; the rules above still judge where
    it leads. Where the link itself may lie for that depends on where it leads: for a path in the project, inside the
    project's directory or a worktree's place; for a path in a temporary directory, inside that temporary directory;
    for a path anywhere else on the machine, anywhere. A link lying inside a temporary directory must also, with every
    folder from the temporary directory down to it, belong to the user the daemon runs as and be closed to writes by
    others — not checked for a link to a file of a project kept there. Any other link, the project's directory, a
    worktree's place or a temporary directory itself, and a path ending in `/`, `/.` or `..` are shown as what they
    resolve to. The path is
    checked again by the rules above as it is shown; being something the system could launch does not stop a file, or a
    macOS package folder, being shown. A failure raises an error alert titled that it could not open in the file
    manager, with the sentence and remedy the same failure of a click opening a folder on the host gets (above), the
    system's own failure being the file manager's.
  - **Default application** opens a file with the operating system's default application, as it would open from the
    file manager. It is not offered for a file the system could launch rather than show (above), which has File manager
    alone. The path is checked again by the rules above as it is opened, the rule about other users of the machine
    included for a file of a project kept inside a temporary directory, and one that no longer passes them is not
    opened. A failure raises an error alert titled that it could not open in the default application, with the
    sentence and remedy the same failure of a click opening a folder on the host gets (above), the system's own failure
    being the default application's.
- **In a browser and in a remote window** of the desktop application nothing is opened on the daemon's machine, whose
  screen may not be in front of the user: opening a folder on the host and Open in are only the desktop application's
  own window's on its local daemon (see "Where they are offered" in
  `docs/product/actions-that-open-on-the-daemons-machine.md`). A file link opens in the file viewer as in any window; in
  a remote window a copy of the file can be opened on this computer from there (see "Download and open" in
  `docs/product/file-viewer.md`). A folder is a link only when it lies in the project and has a README or index file,
  which a click opens in the viewer, the viewer saying why where it cannot show that file; any other folder stays plain
  text. Cmd/Ctrl changes nothing about a click, and the editing menu has no Open in.
- **When paths are checked**: only paths on screen, or under the pointer, are checked; those that appear together are
  checked together, about 120 ms after they appear, at most 64 at a time. An answer is kept for about 30 seconds for a
  path found and about 10 seconds for one that was not, and a path still on screen is checked again once its answer is
  older, the next time the screen changes or the pointer passes over it — so a path named before the agent writes the
  file becomes a link shortly after the file exists, and one removed stops being a link. A check that fails leaves a
  path as it was, and plain text when nothing was known of it. Every answer is dropped when the terminal is cleared to
  draw a session afresh, a fresh paint sent to a client that fell behind the output included.
- **How long a check or a click may take**: finding the project's directory and its worktree places has five seconds,
  and while that has not finished no path of the check is a link. The paths then have two seconds, together, checked by
  the place they lie on — the project's directory or worktree place they are written in, else the folder of the home
  directory they are in (`~/nas`), else the first two folders from the top of the file system (`/Volumes/Backup`) — up
  to four places at a time. The paths of a place not answered in time, such as a disk that does not respond, are plain
  text, and stay so at every later check until that place's stalled look ends; the paths of other places are still
  answered, unless four places stall at once, when those not yet started are plain text too.

  A click that looks the path up again — a file outside the project opened in the file viewer, a folder opened on the
  host, File manager and Default application — has the same limits: five seconds for finding the project's places, then
  two seconds for the path, by the same places. One not answered in time is refused, and so is one, at once, while
  the project's places or the path's place are still stalled from an earlier look, a check's or a click's alike; the
  refusal is the did-not-respond-in-time one under "A click" above. Reading a file's content, once it is found, has no
  time limit of its own. A file inside the project is read from the directory the check found it in, without looking
  the path up again.

## In the iOS app

The terminals of the iOS app, a session's and a shell's alike, turn the same text into links by the rules of "Web
addresses" and "File paths" above, web addresses broken over rows included. They differ in the following:

- **A link is underlined all the time**, in the app's accent colour. Its text keeps the colour the program gave it.
- **A tap opens a link**, at once:
  - a web address on the device's own loopback opens through the device's connection, in a browser inside the app (see
    `docs/product/web-pages-on-a-device-in-the-ios-app.md`), and any other in the system browser;
  - a file path opens as in a browser (see "In a browser and in a remote window" under "File paths" above): a file, or
    a project folder's README or index file, in the file viewer, over the terminal. Any other folder is no link.
- **A tap on a link does nothing else**: it does not raise the keyboard, and a program that takes mouse clicks gets
  none. A tap anywhere else raises the keyboard and goes to such a program as usual.
- **Selecting text does not open a link**: a long press on one shows the editing menu, which has no Open in, and while
  text is selected a tap on a link clears the selection. The first tap of a double tap already opens the link, so a word
  inside a link is selected with a long press and then **Select**.
- **An OSC 8 hyperlink's real target is not shown** before it opens, there being no tooltip.
- **Links that share cells**: an OSC 8 hyperlink comes before a plain-text address, and either before a file path. The
  one that gives way is no link at all, not even on the cells it has to itself.
- **An address whose host is an IP address not in its usual form** (`http://127.1/`) is a link too, and opens as the
  address it stands for does.
- **VoiceOver** reaches each link on screen as an element of its own, after the terminal's text, named by the text the
  link shows. Activating it opens the link, as a tap does.
- **Known limit**: on a row holding right-to-left text, the underline and the place to tap may stand beside the link's
  text rather than on it.
