# File viewer

The **file viewer** is a read-only dialog that shows one file, or one change, at a time. At a window width of 768 px or
less it fills the available window area, without outer margins, rounded corners or a shadow; connection and update
notices at the bottom remain outside it. At wider widths it is nearly as large as the window, at most 1440 px wide. It
is opened from four places:

- **a file's row in the project pane's Files mode**, by a click or Enter on the row (see "A row's actions" in
  `docs/product/project-pane.md`);
- **a change in the project pane's Git mode**; what the viewer shows of a change, how it moves through the change list,
  closes and follows a change is in `docs/product/project-pane-git-change-viewer.md`;
- **a file or folder path link in a session's conversation view or a shell terminal** (see "File paths" in
  `docs/product/terminal-links.md`), whether the file lies in the project or anywhere else on the machine the daemon
  runs on; how
  that differs is in "Opened from the terminal" below;
- **a result of Find in files**, at the result's line, shown as a file opened from the terminal is (see "Opening a
  result" in `docs/product/finding-in-files.md`).

Nothing can be edited or saved in it.

A full-width groove below the file-path and details row separates the header from the content. The content fills
the remaining lower area to the dialog's edges, with reading padding inside the code, document or image view.

## The header

The header has three parts, one under the other:

- **The title** — the file's name, and after it the tags saying what the subject is, which only a change carries
  (see "Opening a change" in `docs/product/project-pane-git-change-viewer.md`). The name comes first and the tags follow
  it, on screen and in what assistive technology is given alike — "server.ts: Unstaged, Modified". The tags never
  shrink, so the name is what the fade cuts.
- **A subtitle**, a line of its own directly under the title, which carries one thing only: the commits a committed
  change is read from. It belongs to the title as a tag does, but is far too long to sit among them.
  A subject with no such commits has no such row at all. Its start aligns with the file-path icon in the details
  below. Long branch and commit identifiers can wrap across lines, breaking between characters to use the available
  width. Where the subtitle is still cut off it fades out and carries its full wording as its tooltip.
- **The details** — the file's path within the project, its size and the path a rename came from — beside the
  **controls**, which hold the end of the details' last row, bottom-aligned with it. They move to a row of their own
  directly above the content, at its trailing side, only when that last row does not fit beside them; there is no
  fixed width at which they wrap. Their fixed order is **Find in file** (see
  `docs/product/finding-in-the-file-viewer.md`), then **Copy path**, then the diff's unified-or-split choice, then the
  wrap choice (see "Wrapping long lines" below), then the **source choice** — the document-or-source choice for a
  Markdown file (see `docs/product/markdown-documents.md`) or the image-or-source choice for an SVG (see "An SVG as an
  image or as its source" below) — then **File manager** and **Default application** — only in the desktop application's
  own window on its local daemon; in a remote window, **Download and open** alone in their place, and in a browser
  nothing. The source choice comes after Find in file and the wrap choice,
  which its source view brings and its other view does not, so they appear before it and pressing it leaves it under
  the pointer. The size shows as a tag of its own, drawn as the title's neutral stage tag
  is, where the size is known; a rename's origin reads as a sentence naming the path. A file outside the project,
  which only a terminal's path link opens, shows its full path on the daemon's machine — under the
  home folder written from `~` on a Linux or macOS machine — and Copy path copies it as shown.
  Right after the file's path stand the marks of the **notices about the whole file or change** on screen, one mark per
  notice (see "Notices and stand-ins" below); they belong to the path's own item, and the path's fade cuts only the
  path, never them. They come before the controls in the keyboard's order.

At most two of the three view choices are ever offered at once, since the source choice belongs to a whole Markdown
file's or SVG's body and the unified-or-split choice to a two-sided diff, and a diff of either keeps its source view
alone. So the header never holds more than Find in file, Copy path, two view choices, and File manager and Default
application or Download and open, and the order on screen is also the order the keyboard moves
through them.

**Copy path** is the same action a file's row offers, on the same path and in the same form (see "A row's actions" in
`docs/product/project-pane.md`), but as a copy button, which says the path was copied on itself rather than in a toast:
its tooltip and name turn from "Copy path" to "Path copied" (see "Copy buttons" in
`docs/product/labels-and-tooltips.md`). A copy that fails raises an error alert saying the path could not be copied, as
on a row.

**Each of the three view choices is a single icon button**: its icon shows the view on screen, pressing it switches to
the other view, and its name — the tooltip and what assistive technology announces — says what pressing will do, so it
alternates between "Show document" and "Show source" for a Markdown file, between "Show image" and "Show source" for an
SVG, between "Show split diff" and "Show unified diff", and between "Wrap lines" and "Do not wrap lines". **Find in
file**, offered only while the viewer shows text to search, is a fourth view control and follows the same convention:
its icon is a magnifier, crossed out while the find bar is open, its name alternates between "Find in file" and "Close
find", and it also tells assistive technology whether the bar is expanded. Nothing about the state is said in colour;
the whole convention is in "Two-state icon toggles" in `docs/product/labels-and-tooltips.md`.

**File manager and Default application** are the two actions of a file row's Open in submenu, on the same live file
and with the same effect (see "A row's actions" in `docs/product/project-pane.md`): File manager opens the folder
holding the file and selects it, Default application opens the file with the operating system's default application, both on the
machine running the daemon. They are offered only on a live file — a file opened from Files or from the terminal, and an
uncommitted change that is not a deletion, in the worktree it is read from; a committed change and a change that deletes
the file have neither. Only the desktop application's own window on its local daemon has them (see "Where they are
offered" in `docs/product/actions-that-open-on-the-daemons-machine.md`): a remote window offers **Download and open**
on the same live files in their place (see "Download and open" below), and a browser has neither. On a file outside the project they are the two actions of
the terminal's Open in on that path, by its rules (see "File paths" in `docs/product/terminal-links.md`). **Default
application is left out for a file the system could launch rather than show** — told by the daemon for a file opened
from the terminal, and by the file's name otherwise — and the daemon refuses to open such a file all the same, one with
an executable bit and no telling name included, so a file that would run is never opened from here. Each is an icon
button whose tooltip is the short name the row's menu uses while the name
announced says what pressing does (see "Tooltips on icon-only controls" in `docs/product/labels-and-tooltips.md`).
Neither says anything when it succeeds; a refusal or a failure raises the same error alert as from a row, with the same
remedy for a file that is no longer there.

The details' last row uses the width the controls leave it, or the whole width once they wrap; any row above it takes
the whole width. The current path, its notice marks and the line counts or file size always share one row: counts and
size keep their width, and the path shrinks to fit. A rename's origin occupies the next row, with compact spacing
between rows, and is then the row the controls end. Both paths stay on one line; when too long, each fades at its
start so its file name stays visible, and carries its full path as its tooltip. The title stays on one line and fades
rather than ending in an ellipsis, with its full text as its tooltip. Both paths show the same name- and extension-based
icons as file rows (see "Rows and the keyboard" in `docs/product/project-pane.md`), with a generic file
icon for unrecognized names. A cut path, title or subtitle runs as a marquee while the pointer is over it (see "Names
too long for their space" in `docs/product/labels-and-tooltips.md`).

**Moving from file to file can move the code below the header**, when the details of one file need a row that the next
one's do not, or when one subject has the subtitle row and the next has none.

## The viewer in the iOS app

The navigation bar carries the file name once, with a change's tags below it. Each path fits on one line beside
any size or line counts. A long path opens at the file name with its start faded. Drag it sideways to read the rest.
After three seconds at rest it returns to the file name. Code and diffs scroll sideways only as far as their content.

The navigation bar's **More** menu offers wrapping while source text is visible and a layout choice for a two-sided
diff. Each icon shows the current state and the label names the action. A change also offers to open its file when
available. The menu disappears when it has no actions.

## What it shows

- **Text** is shown as code, highlighted for its language as told from the file's name, in colours that follow the
  window's appearance (see "What follows the choice" in `docs/product/appearance.md`). A file of more than 10,000 lines
  or 1,000,000 characters is shown as plain text, with a notice saying it is shown without highlighting because it is
  large; within highlighted code, a line longer than 1,000 characters is left unhighlighted. Where the grammar a file
  needs cannot be loaded, or the code cannot be drawn at all, the file is shown as plain text with a failure notice
  saying which of the two it was (see "Notices and stand-ins" below). Where the part of Octoboard that draws code or
  Markdown documents could not be loaded, it is loaded again once the viewer shows another file or change. A
  **Markdown** file opens as a rendered document instead, with its source a choice away (see
  `docs/product/markdown-documents.md`).
- **Images** — PNG, JPEG, GIF, WebP, BMP, ICO and SVG; AVIF on macOS 13 and later — open scaled down to fit and
  never above their actual size, on a checkerboard that shows their transparent areas, and can be zoomed and panned
  (see "Zooming an image" below). An image is only displayed: an SVG's scripts
  never run and nothing it refers to is fetched. An SVG shown as a whole file has its source a choice away (see "An SVG as
  an image or as its source" below). An image that cannot be decoded is an error in its place (see "Notices and
  stand-ins" below); an SVG that cannot be decoded is shown as its text instead, with a failure notice saying so.
- **A large image** — one larger than the 4 MiB a read delivers and at most **32 MiB** — is read in parts and shown
  exactly as a smaller image is, with the same header, when it is a file the viewer opens as a file: from Files, from
  the terminal, or from a result of Find in files, read live from the project, a worktree or anywhere else on the
  machine the daemon runs on. It is told by its name alone, which ends in `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`,
  `.bmp`, `.ico` or `.avif`, in any case. Until all of it has arrived the viewer says it is loading, as for any file,
  with no measure of progress; the iOS app instead shows a bar saying it is opening the file, with how much of its size
  has arrived. Such a file that cannot be decoded as an image is an error in its place, as any image
  that cannot be decoded is, not the too-large stand-in. Everything else keeps the 4 MiB limit: an SVG, which is text,
  an image past 32 MiB, a change — a committed version, a side of a comparison, a path in conflict (see
  `docs/product/project-pane-git-change-viewer.md`) — a folder's entry file, read before the viewer opens (see
  "Opened from the terminal" below), and the images a Markdown document names (see
  `docs/product/markdown-documents.md`).
- **Any other binary file** says it cannot be displayed, with its size, and **a file larger than the 4 MiB a read
  delivers** says it is too large to display, with its size where the daemon gives it, whatever it holds but for a
  large image (see the bullet above). Under either, a live file (see "The header" above) has a button that opens it
  outside the viewer: **Open in default application** in the desktop application's own window on its local daemon,
  which is the header's Default application; **Download and open** in a remote window of the desktop application (see
  "Download and open" below). A browser offers neither, and a file the system could launch rather than show has no
  such button.
- **While a file is being read**, and until its code is drawn, the viewer says it is loading. It never shows another
  file's content under this file's name, not even for a moment while moving between files. Assistive technology is
  told it is loading while the file is read — in a viewer just opened, after the viewer itself has been announced —
  but not while its code is drawn.
- **A file that cannot be shown** says why (see "Errors" in `docs/product/project-pane.md`).

## Notices and stand-ins

What the viewer says about the subject on screen — a file or a change — takes one of three shapes, chosen by how
much of the subject it still has to show.

**A notice** says something about content the viewer is still showing. It is a **status mark** — a small glyph, one
per notice, never a block of text over the content. Each notice is in one of three tones, and each tone has its own
glyph shape as well as its own colour, so a tone never rests on colour alone:

- **a note**, an accent-coloured circled `i`, states how the content is drawn and why, for what this file or change is —
  a size budget, a change read at an older version, lines that stay collapsed because the whole file is not to be had, a
  change with no differences whose content is shown whole in place of a diff;
- **a warning**, an amber warning triangle, says something about the content that has to be known before reading it —
  a side of a change that lies outside the project, or a change with no differences whose content could not be shown,
  its stand-in still true;
- **a failure**, a red circled `!`, reports that something went wrong, so the view on screen is not the one that was
  asked for — a read that failed, a grammar that could not be loaded, code, a diff or a document that could not be
  drawn, an image that would not decode.

A mark is named by the notice's sentence, and that sentence is what it opens; where the notice carries what the system
or Git said, that text follows the sentence in the popover as raw text, and is never in the sentence or the name. Every
mark, whatever its tone, is a button and a tab stop that opens the sentence in a popover, with no tooltip, under the
rules of a failure mark (see "Failures, warnings and notes marked at their point" in `docs/product/error-alerts.md`): a
mouse resting on it opens it without moving keyboard focus, and it stays open while the pointer moves into it, so its
text can be selected and copied with the mouse; a mouse click opens nothing; and a tap, Enter or Space, or assistive
technology opens it with keyboard focus inside.

Where a mark stands follows from what its notice is about:

- **The whole file or change on screen**: right after the file's path in the header (see "The header" above), the marks
  ordered failures first, then warnings, then notes. These are syntax highlighting turned off because the file is large,
  or because its grammar could not be loaded or its code could not be drawn; a Markdown document that could not be
  drawn; an image shown as its text; a side of a change outside the project; a change with no differences, or a rename
  with no change to its content, and why its content could not be read in full; a patch shown as plain text because it
  is large or could not be drawn; a missing newline at the end; and what an expansion of a diff's collapsed lines says
  or why it failed (see `docs/product/project-pane-git-change-viewer.md`).
- **One side of an image change shown side by side** (Before and After): what is said about that side's own content —
  the image shown as its text, and that text's own highlighting notices — stands beside the side's heading instead, in
  the same order. A side with marks starts its content level with a side without. An image shown alone keeps these
  marks after the path.
- **One spot in a rendered Markdown document**, where the mark stays at that spot. For a diagram or a block formula
  shown as its source, the mark stands at the start of that source, level with its first line. For an image, or a
  formula inside a paragraph, the mark sits in the paragraph at the text's size; inside a link it is drawn right after
  the link rather than in it, so pressing it does not follow the link. A mark there is a tab stop in the document, as
  a link is (see "Selecting and copying" below).

A failure notice opens no error alert: the content the viewer still shows is what the user came for, and the notice
is the failure's only presentation. A notice already there when the content is first drawn is not announced. One that
appears after the content is drawn, a failure notice included, is announced once as a status, including what a diff
says about collapsed lines (see "Expanding the collapsed lines" in `docs/product/project-pane-git-change-viewer.md`).
That announcement is withdrawn about 5 seconds after it is made, so assistive technology reading the viewer line by
line meets the sentence once, on its mark.

**A stand-in** fills the body when there is nothing to draw at all: the empty state's own panel, centred in the body — a
glyph saying what kind of nothing this is, a heading naming it, and, where there is more to say than the heading
carries, a line under it, which is where a size goes (see "The full panel" in `docs/product/empty-states.md`), and,
under a live file that cannot be displayed or is too large, the button that opens it outside the viewer (see "What it
shows" above). It is what the viewer shows for

- nothing it can show at all: a body it cannot display or a file too large to display, with its size — or, for a change
  between two such bodies, the size before and after — and a change with no diff at all, which take the same glyph;
- a change with no differences to show — its two sides holding the same content, or a rename with no change to its
  content — but only where that content could not be read; where it was read, the change shows the file whole with a
  note instead (see "What it shows" in `docs/product/project-pane-git-change-viewer.md`);
- a side that is not a file: a symbolic link, or a repository of its own;
- a subject nothing has been read of yet while the connection to the daemon is lost, which is deliberately this same
  neutral stand-in rather than an error, the read resuming on its own (see "When the open file changes" below). This
  one stand-in is hidden from assistive technology, which hears the state as one sentence from the viewer itself
  instead (see "A state another region already announces" in `docs/product/empty-states.md`).

**An error** fills the body when the file or change cannot be opened at all: an empty-state failure, centred in the
body, with the same red circled `!` as a failure notice, headed that it could not be opened, with the reason under it
and any details under that (see "Errors" in `docs/product/project-pane.md`). An image that was read but cannot
be decoded, and has no text to fall back to, is the same kind of error, headed that the image cannot be displayed, with
what to check about the file. Neither has Try again. A file still in conflict whose content cannot be read shows the
first of these errors and nothing more — no mark after the path — its conflict being said by the title's Conflicted
tag (see "Opening a change" in `docs/product/project-pane-git-change-viewer.md`). Each opens no error alert, and is
announced to assistive technology, once and as an alert, when it appears after the viewer was drawn (see "Failures
shown on the screen" in `docs/product/error-alerts.md`).

A reason the viewer gives for a read that failed — in an error or in a failure notice — does not repeat a path the
header already shows: when the reason is about the file on screen, it speaks of "this file" instead. A reason about any
other path, such as a parent folder or the path a rename came from, still names that path, and a reason the viewer
has no words for is the sentence of a failure Octoboard has no message of its own for (see "Failures shown on the
screen" in `docs/product/error-alerts.md`), its own text kept apart as raw text.

## A Markdown file as a document

A Markdown file opens as a rendered document — what it shows, how it looks and reads, its links, images, diagrams and
formulas — as described in `docs/product/markdown-documents.md`.

## An SVG as an image or as its source

An SVG shown as a whole file opens as its **image**, and the header's source choice (see "The header" above) switches
between the image and its **source**. Its icon shows the view on screen — a picture while the image is shown, a code
glyph while the source is — and source is its pressed state. The source is the code view every other text file gets,
so Find in file (see `docs/product/finding-in-the-file-viewer.md`) and the wrap choice (see "Wrapping long lines"
below) are offered on it, and not on the image.

- **Where it is offered**: an SVG opened for itself — from Files, from the terminal or from a result of Find in files —
  and, in the Git mode, every SVG shown whole as such a file is — an untracked SVG, the version inside the project of a
  rename across the project's boundary, and a change with no lines to draw (see "What it shows" in
  `docs/product/project-pane-git-change-viewer.md`). Nowhere else an SVG appears offers it: not a side of a comparison,
  a diff, the file behind a path in conflict (shown as its source) or the preview in Find in files.
- **The image is the default.** The choice is remembered, like the other view choices: it holds for the next SVG, and
  after the application restarts. It is kept apart from the Markdown file's document-or-source choice, so choosing one
  never changes the other. It is kept by the client for itself, and in the desktop application by each window (see
  `docs/product/settings-the-client-keeps.md`).
- **An SVG opened at a line** opens in its source, at that line (see "Opening at a line" below).
- **An SVG whose image cannot be decoded** is shown as its text, with the failure notice saying so (see "What it
  shows" above), and offers no choice, its text being all there is to show. Opened at a line, the text is shown at that
  line, marked as any file opened at a line is.
- **In the iOS app** the image is zoomed with a pinch and panned, with no zoom bar or shortcuts.

## Wrapping long lines

The **wrap control**, one of the header's three view choices, chooses whether lines too long for the viewer's
width are broken onto the next line; its name alternates between "Wrap lines" and "Do not wrap lines". **Nothing wraps
until it is turned on** in what the viewer shows as source text — prose as much as code. It is one choice for all of it,
files and changes alike: code, a file shown as plain text, a Markdown file's source, an SVG's source, a diff, a plain
patch, and the file behind a path in conflict. The choice is remembered, like the unified-or-split choice: it holds for the next file
and the next change, and after the application restarts. It is kept by the client for itself, and in the desktop
application by each window (see `docs/product/settings-the-client-keeps.md`).

- The control is there only while the viewer shows source text whose lines could wrap. An image change whose sides fell
  back to their text has the one choice between them rather than one for each side. An image shown as an image, a binary
  file, anything the viewer fills with a stand-in rather than content (see "Notices and stand-ins" above), an error and
  a rendered Markdown document — which wraps whatever the choice says (see `docs/product/markdown-documents.md`) — offer
  none.
- **While lines do not wrap, a long one is read by scrolling sideways with the pointer.** Those scrollers take no
  keyboard focus, and Left and Right in the viewer move between subjects (see "Moving between files" below), so from
  the keyboard the way to the end of a long line is to turn wrapping on. A short file or diff fills the available
  content height, with its lines at the top and its horizontal scrollbar at the bottom of that area.
- In the split layout, wrapped lines keep the two sides' rows level with each other.

## Selecting and copying

The **code region** — a file's code, highlighted or plain, or a change's diff or plain patch — takes keyboard focus,
with Tab or a click, so it can be scrolled from the keyboard; reached with Tab it shows a focus ring. Tab again leaves
the region, unless it holds a diff whose collapsed lines can be expanded, whose controls it enters first (see
"Expanding the collapsed lines" in `docs/product/project-pane-git-change-viewer.md`).

With keyboard focus on the code region, **⌘A** (Ctrl+A off macOS) selects that region's code and nothing else: not
its line numbers, not a diff's markers, and not the viewer's title, path and size, so copying takes the code alone.
While the code has not been drawn yet, the key selects nothing. An image change whose sides both fell back to their
text is two code regions, and the key selects the one with keyboard focus.

A **rendered Markdown document** (see `docs/product/markdown-documents.md`) is a region of the same kind, named for the
file as the code region is: Tab or a click puts keyboard focus on it so it can be scrolled from the keyboard, and Tab
from there goes on, in the document's order, through each link, each diagram, each block formula and each notice's mark
in it, before leaving it. An inline formula is a stop only while it is wider than the line (see
`docs/product/markdown-documents.md`). ⌘A with keyboard focus on the document selects the document and not the viewer's
title, path and size. Copying a selection that is the whole document puts the file's **Markdown source** on the
clipboard, the source inside its fenced blocks included, which a selection of the drawn document cannot reach; a
selection of part of the document copies as what is selected.

**The text menu.** Right-clicking a code region or a rendered Markdown document opens a menu of its text at the
pointer, in the desktop app and in a browser; on macOS, Control-click opens it too. With keyboard focus on the region,
or on a control inside it such as a link, the context-menu key or `Shift+F10` opens the same menu. There is no menu
button. Its items form one group:

- **Copy**, offered only while text inside that region is selected, copies what ⌘C (Ctrl+C off macOS) would copy
  there: the selected text, or, for a selection that is the whole rendered document, the file's Markdown source. Where
  the platform has no clipboard, or it refuses, the text is copied through the browser's selection copy instead; only
  when neither works does an error alert say the selection could not be copied, with its own clipboard remedy (see
  "Recovery and unexpected errors" in `docs/product/error-alerts.md`).
- **Quote**, offered only while text inside that region is selected, writes what Copy would copy — the selected text,
  or, for a selection that is the whole rendered document, the file's Markdown source — into the input of the session
  the window shows, as a block quote that is not sent (see "What Quote writes" in
  `docs/product/terminal-copy-paste-and-selection.md`). It goes to that session whatever opened the viewer. It is
  disabled, saying under its name that no session is ready for input, while the window shows no session, or the
  session shown is archived, cannot accept input, or is held by an account switch (see "While a session is switching"
  in `docs/product/switching-session-accounts.md`); and, saying that the program is not accepting pasted lines, while
  the program on that session's screen has bracketed paste mode off. Chosen, it writes the quote once the menu has
  closed and, in one step, closes the viewer and uncovers the conversation view: what of the right pane covers the
  conversation view's area is cleared as the layout stands (see "Clearing what covers the conversation view's area" in
  `docs/product/right-pane-panels.md`), an open archive view is closed, and the Remote devices or Scheduled tasks page
  is left. Leaving a page whose form holds changes not saved asks first (see "The question" in
  `docs/product/leaving-a-form-with-unsaved-changes.md`): **Keep editing** keeps the page, and keyboard focus goes to
  it; **Discard** leaves it. Keyboard focus then goes to the conversation view's input, so the user can go on typing under the
  quote; after a tap it goes to a control that takes no text instead, as any focus handed to the conversation view does (see
  "Focus after a tap" in `docs/product/moving-focus-between-regions.md`). With another dialog still open once the
  viewer has gone, focus is left where it is. Nothing announces the quote. If the session can no longer take the quote
  by the time the menu has closed, nothing is written and an error alert says so (see "What Quote writes" in
  `docs/product/terminal-copy-paste-and-selection.md`); the viewer stays open, with the selection kept. While that
  session's message composer is on, the quote goes into the composer instead, Quote is disabled for none of the
  reasons above, and focus goes to the composer's editor (see "Text from elsewhere: Quote and Add as context" in
  `docs/product/message-composer.md`).
- **Select all** does what ⌘A does with keyboard focus on that region (see above): the code alone, or the whole
  document.

On macOS a right-click on text with nothing selected first selects the word under the pointer, as the platform does,
so Copy and Quote are then offered for that word.

The selected text stays highlighted while the menu is open, and the highlight follows it when the window is resized.
Only the text itself is highlighted, where the browser's own selection may fill a table cell or a list row; code keeps
its syntax colours. In a high-contrast (forced colours) mode the text is outlined instead of filled. If what the
region shows changes while the menu is open, as when the file changes on disk, the highlight goes; the menu stays, and
Copy and Quote still use the text that was selected when it opened.

The selection survives the menu: closing it without Select all — with Escape, a click elsewhere or Copy — leaves the
text that was selected when it opened selected, and opening it again before it has gone offers the same text. A
right-click puts keyboard focus on the region, unless a control inside it already has it; closing the menu gives focus
back there.

In a browser, a right-click on a link or an image inside a rendered document shows the browser's own menu instead; in
the desktop app it opens the text menu. Nothing else the viewer shows has this menu: an image shown as an image, a
stand-in, or an error (see "Notices and stand-ins" above).

While text inside the viewer is selected, the Left and Right arrow keys leave it selected rather than moving to
another file (see "Moving between files" below).

## Finding in the file

**Find in file** — ⌘F (Ctrl+F off macOS) or the header's Find in file control — searches the text the viewer shows and
highlights what it finds, as described in `docs/product/finding-in-the-file-viewer.md`.

## Zooming an image

An image opens fitted to the view and can shrink to half that scale to reveal the corner under the zoom bar.
Use the bar over the top trailing corner, ⌘+, ⌘− and ⌘0 (Ctrl off macOS) anywhere in the viewer, a pinch,
⌘ or Ctrl with the wheel, or a double-click to zoom. Pan the image when it is larger than the view.
See `docs/product/zooming-images-in-the-file-viewer.md`.

## Moving between files

**Previous file** and **Next file**, beside the title at its leading side at the top of the viewer, and the **Left**
and **Right** arrow keys move to the file before and after the one shown, without closing the viewer. In a viewer
opened from Files, they move through the file rows the tree shows, top to bottom (in the order described in "Order"
in `docs/product/project-pane.md`): folders are skipped, and so is everything inside a collapsed folder. They stop at
either end rather than going round, Previous file disabled on the first file and Next file on the last. With a
file-name filter active, they instead follow the filter results' visible file rows in their displayed order (see
"Filtering by file name" in `docs/product/project-pane.md`). A file shown as removed moves on to the files that were
beside it. How they move through the Git mode's change list is in `docs/product/project-pane-git-change-viewer.md`. A
viewer opened from the terminal has neither button, and the keys do not move it (see "Opened from the terminal"
below).

- Under a right-to-left language the keys are mirrored: Right moves to the previous file and Left to the next.
- The keys do nothing while a modifier is held, during an input method's composition, when keyboard focus is on a
  control that uses the arrow keys itself, or while text inside the viewer is selected, so a selection made for copying
  is not lost. A key held down moves on file after file.
- No key pressed in the viewer reaches the terminal.

## Closing it

**Escape**, the viewer's **Close** button, or a press on the dimmed area around it closes it (see "What an open dialog,
menu or popover covers" in `docs/product/window-layout.md`). While the find bar is open, Escape closes the bar instead,
and only the next Escape closes the viewer (see "Closing the find bar" in `docs/product/finding-in-the-file-viewer.md`).
Keyboard focus then goes, for a viewer opened from Files, to the tree row of the file it showed last, not necessarily
the one it was opened from; for one opened from a Find in files result, to the Files panel's Find in files button
while the panel still shows it, and to the conversation view otherwise; for one opened from a terminal, back to that terminal — from a shell terminal of the
Terminal panel, back to that shell terminal while its tab is still there and shown, and to the conversation view
otherwise. A change viewer's closing is in `docs/product/project-pane-git-change-viewer.md`.

## When the open file changes

In a viewer opened from Files, the listings that keep the tree up to date (see "Keeping the tree up to date" in
`docs/product/project-pane.md`) also decide when the open file is read again, so it follows changes on disk:

- a file that is rewritten in any way — a rewrite of the same size, or another file put in its place, included — is
  read again and shows its new content;
- a file that is gone, or whose folder is gone or can no longer be listed, is read again and then shows why it cannot
  be shown, its row staying in the tree as removed (see "The selected file" in `docs/product/project-pane.md`);
- a file shown as gone that comes back shows again;
- a file that kept changing while it was being read is read again at each new listing of its folder, until a read
  succeeds.

A viewer opened from the terminal is not read again as the file changes on disk; clicking the link again reads it
afresh.

In either, a read that finds the file unchanged leaves what is shown as it is. When the connection to the daemon is
lost, the content shown stays until the connection is back, and then the file is read again; a file that had nothing on
screen yet says, in the neutral stand-in rather than as an error (see "Notices and stand-ins" above), that the
connection was lost and that it is read again once the connection is back.

## Opened from the terminal

A click on a file path link in a session's conversation view, or in a shell terminal of the Terminal panel (see "The shell
terminal" in `docs/product/terminal-panel.md`), always opens the file in the file viewer, whatever kind of file it is
and wherever the link may lead (see "File paths" in `docs/product/terminal-links.md`): a file inside that terminal's
project — its directory or its place in a worktree of the same repository — from the directory it was found in, and a
file anywhere else on the machine the daemon runs on from where it lies. It is never opened on the host by the click.
The viewer reads and shows it as any file (see "What it shows" above): a binary file that is not an image it draws, such as
a PDF, says it cannot be displayed, and a file that cannot be read says why in the viewer. Such a file is opened in its
default application only by the user's own choice of Default application, in the viewer's header (see "The header"
above), on the stand-in of a file the viewer cannot display (see "What it shows" above), or under Open in in the
terminal's editing menu.

**A file outside the project** is read by the rules that make its path a link, checked again at the read: one that no
longer passes them — gone, or, inside a temporary directory, changeable by other users of the machine — says so in the
viewer in place of the file, and raises no error alert. Looking the path up again has the time limits of any click on
a path link: a look the machine the daemon runs on does not answer in time, or one at a place still stalled from an
earlier look, says in the same way, in place of the file, that it did not respond in time (see "How long a check or a click may take" under "File paths" in
`docs/product/terminal-links.md`); reading the file once it is found has no time limit of its own. It has no project around it, so
in a Markdown file there a relative link stays its text and a relative image shows its alt text. A hub session,
which has no project, opens such files the same way.

**A folder** inside the same project or worktree place opens its **entry file** in the viewer, when it has one: a
regular file directly in the folder named `README` or `README.<anything>`, or, when there is none, one named
`index.<extension>`, the names compared without regard to case. Among several candidates of the same kind, a name
ending in `.md` comes first, then one ending in `.markdown`, then any other, each group in alphabetical order without
regard to case. A symbolic link is not taken for an entry file, and nothing below the folder's own files is looked at.
The entry file is read first, from the directory the folder was found in:

- when it is text, or an image the viewer draws, it opens in the file viewer, showing what was read at once rather than
  saying it is loading, and without a line — a `:line` written after the folder's path plays no part;
- when the folder has no entry file, or its entry file is binary and not an image the viewer draws, is larger than the
  4 MiB a read delivers (an image included), or cannot be read for any other reason, the folder itself opens in the file manager on the
  machine the daemon runs on, as a folder outside the project does; an entry file that cannot be read raises no error
  alert;
- **Cmd+click** (Ctrl+click on other systems) opens the folder in the file manager straight away, without looking at
  its entry file. On a file link the modifier changes nothing.

A folder outside the project always opens in the file manager. On macOS, wherever a click would open a folder
in the file manager, one the system treats as a package is refused instead (see "File paths" in
`docs/product/terminal-links.md`).

In any window but the desktop application's own on its local daemon — a browser or a remote window, which offer no
file manager (see "Where they are offered" in `docs/product/actions-that-open-on-the-daemons-machine.md`) — a folder is
a link only when it has an entry file, a click opens that file in the viewer whatever it holds, the viewer saying why
where it cannot show it, and Cmd+click changes nothing.

**The viewer is shown over the window and leaves the right pane as it is**: no Files panel is opened and no tree row is
selected. It shows only the file it was opened on: it has no Previous file or Next file, and the arrow keys do not
move it. A file found in a worktree is read from that worktree; its path in the header, and what Copy path copies, is
its path within the project's place in that worktree, and File manager and Default application act on the file there.

A path link that carries a line opens the file at it (see "Opening at a line" below).

**Links in a Markdown document** opened from the terminal open in the same viewer, as in any document (see
`docs/product/markdown-documents.md`), with two differences: a link to a folder is not told from one to a file, so it
opens as a file and the viewer says why it cannot be shown; and in a document read from a worktree or from outside the
project, a relative link stays its text and a relative image shows its alt text, as an address that is not a project
file does.

**The first time a viewer is opened from the terminal** its code is loaded, and nothing is shown until it has loaded.
A load that fails raises an error alert, titled that the file viewer could not be shown, saying that it did not load
and that opening the file again tries once more; it is a known failure and asks for no report. The next click tries
again. In a page the daemon serves, talking to the daemon at the address it was loaded from (see "The UI the daemon
serves" in `docs/product/server-form.md`), the alert says instead to reload the page, then open the file again, since a
page left open across a restart of the daemon into another build asks for code that daemon no longer has.

## Opening at a line

A file is opened at a line from a path link that carries one — `:line`, `:line:column`, or a compiler's
`(line,column)`, a column playing no part — and from a result of Find in files, which also marks the matches on that
line (see "Opening a result" in `docs/product/finding-in-files.md`).

- In highlighted code the line is marked as selected and scrolled to the middle of the view once the code is drawn.
- In a file shown as plain text — past the highlighting budget, or because its code could not be drawn — the line is
  scrolled to but not marked; matches on it are still marked.
- The view scrolls only up or down to the line. While lines do not wrap, it scrolls sideways only to bring the first
  marked match into view where it is out of view, as on a long line, leaving some of the text before it showing.
- A Markdown file opens in its source, at the line, whatever the remembered document-or-source choice says, until the
  user chooses a view for that file; that choice is then remembered as usual (see `docs/product/markdown-documents.md`).
  The same file opened at another line opens in its source again. An SVG does the same with its image-or-source choice
  (see "An SVG as an image or as its source" above).
- The line is brought into view once for each file and line: redrawing the code — a change of appearance or of the
  wrap choice — does not scroll back to it. A line the file does not have leaves the file at its top. An image other
  than an SVG ignores the line.
- **Marked matches** look like the find bar's current match (see "The matches" in
  `docs/product/finding-in-the-file-viewer.md`), and the find bar's own highlights are drawn over them. They stay while
  the file is shown at that line, redrawing the code included, and go when another file or line is shown.

## Download and open

In a remote window of the desktop application, where nothing is opened on the daemon's machine, **Download and open**
copies the file to this computer and opens the copy with this computer's default application for it. What may be
copied, how it travels, where the copy is kept and what is refused is in "Files opened on this computer" in
`docs/product/links-and-files-in-a-remote-window.md`. It is offered on every live file (see "The header" above), in two
places: as an icon button at the end of the header's controls, whose tooltip and name are "Download and open", and as
the button of the stand-in of a file the viewer cannot display or finds too large (see "What it shows" above). It is
not offered for a file this computer could launch rather than show. Both start the same copy, and there is one copy at
a time.

- **While the file is copied**, the header's button shows that it is busy and does nothing more. A stand-in shows, in
  its button's place, a progress bar named for the file being downloaded, how much has arrived of the file's size — or,
  until the first part has arrived, that the size is not known yet, the bar then showing no amount — and **Cancel**.
  Assistive technology is told once that the file is being downloaded, and the bar says how far it is. Focus on the
  stand-in's button moves to Cancel as the copy starts, and back to the button when the copy ends.
- **Cancel, closing the viewer, or moving it to another file** ends the copy and removes what had arrived, and says
  nothing. Nothing is copied in the background.
- **When the copy is complete** it is opened, and the viewer says nothing. Choosing Download and open again copies the
  file again.
- **A failure** raises an error alert titled that the file could not be downloaded, or, where the whole file arrived but
  no application opened it, that the downloaded file could not be opened, and removes what had arrived (see "Recovery
  and unexpected errors" in `docs/product/error-alerts.md`).
