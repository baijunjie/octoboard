# Copy, paste and selection in the conversation view

The editing menu of the conversation view (see `docs/product/conversation-view.md`), selecting its text with the mouse,
and the text a program running in it copies.

## The editing menu

With a session selected that is not archived, right-clicking its conversation view opens an editing menu in both the desktop app
and a browser. On macOS, Control-click opens it too. With keyboard focus in the conversation view, the context-menu key or
`Shift+F10` opens the same menu; neither key is sent to the agent. Opening it preserves the conversation view's selection, and
closing it returns keyboard focus to the conversation view unless Quote wrote to the message composer (see Quote below).
There is no separate menu button. Copy, Paste, Quote and Select all form one group, in that order, with no divider between them.

- **Open in** is a submenu for the file path link under the pointer: **File manager**, then, for a file, **Default
  application**, named, drawn and ordered as in the Open in of a project pane row (see "A row's actions" in
  `docs/product/project-pane.md`). What each does with a path link, on the machine the daemon runs on, is in "File
  paths" in `docs/product/terminal-links.md`; a folder's holds File manager alone, and so does that of a file the
  system could launch rather than show. It is offered only when the menu was opened with the pointer — a right-click,
  or a Mac's Control-click — on a file path the terminal shows as a link, and then comes first, set apart from the items
  below by a separator. A menu opened from the keyboard, or with the pointer anywhere else, does not have it, and
  neither does any menu in a browser or in a remote window of the desktop application (see "Where they are offered" in
  `docs/product/actions-that-open-on-the-daemons-machine.md`).
- **Copy** copies the terminal text selected when the menu opened or, with nothing selected in the terminal, the text a
  program last copied, while that is still on offer (see "Text a program copies" below). It is disabled with neither.
  When it is disabled while the running program has mouse reporting on, it says under its name how to make a
  selection anyway (see "Selecting with the mouse" below): "Option-drag to select" on macOS, "Shift-drag to select"
  elsewhere. macOS here is what the terminal itself treats as macOS, a browser platform of `Macintosh`, `MacIntel`,
  `MacPPC` or `Mac68K`, so an iPhone or iPad gets the Shift-drag hint. Without mouse reporting it is disabled with no
  reason given.
  Where the platform has no clipboard, or it refuses, the text is copied through the browser's selection copy instead.
- **Paste** reads text from the clipboard and sends it as terminal input, respecting the running program's bracketed
  paste mode, as Cmd+V / Ctrl+V does. A clipboard holding no text but an image pastes the path of a file the image is
  saved as (see `docs/product/pasting-images.md`); one holding neither is pasted as an empty paste rather than refused.
  It is disabled without clipboard reading support, saying under its name that the clipboard is unavailable, and while
  the selected session cannot accept input, with no reason given (the conversation view itself shows why, by its reconnecting
  cover, its disconnected notice or the cover of a process that cannot be reached).
- **Quote** writes the text Copy would copy — the terminal's selection or, failing that, the text a program last copied
  — into the session's input as a block quote, without sending it (see "What Quote writes" below). It is disabled with
  neither, with no reason given; while the selected session cannot accept input, with no reason given, as for Paste;
  and while the program on screen has bracketed paste mode off, saying under its name that the program is not
  accepting pasted lines. Only the conversation view offers it: a shell terminal's editing menu has no Quote, since a
  shell would run the quoted lines. It closes and uncovers nothing. While the session's message composer is on, the
  quote goes into the composer instead, and Quote is disabled only with nothing to quote (see "Text from elsewhere:
  Quote and Add as context" in `docs/product/message-composer.md`).
- **Select all** selects the terminal's contents, including its available scrollback, for copying.

The clipboard is read only when Paste is chosen, so merely opening the menu does not request clipboard access. If
clipboard access completes after the user switches sessions or the original session can no longer accept input, the
paste is discarded. It is never redirected to another session. A failed clipboard read, or a copy that neither way
allows, shows an error alert.

## What Quote writes

Quote writes text into the session's input as a Markdown block quote for the user to go on typing under. This applies
to the editing menu above, the text menu shared by the file viewer and Find in files (see "Selecting and copying" in
`docs/product/file-viewer.md`) and the Report panel (see "Selecting and quoting report text" in
`docs/product/report-panel.md`). The quote reaches the agent as a message only when the user sends the input.
While that session's message composer is on, the quote is written at the end of the composer's text instead of into the
terminal, and only the first three rules below apply to it (see "Text from elsewhere: Quote and Add as context" in
`docs/product/message-composer.md`).

- Every line of the text is prefixed with `> `; a blank line inside the text becomes `>` alone.
- Blank lines before the first and after the last line with text are dropped, and so is whitespace at the end of each
  line. A text of nothing but blank lines writes nothing.
- A blank line follows the last quoted line, so what the user types next starts a paragraph of its own under the
  quote; a line right under it would be taken into the quote by Markdown. In the message composer, the quote ends with
  one line break instead, and the line typed under it is set apart as the message is sent.
- A quote added to an input that already holds text starts on a new line. The terminal cannot read the agent's input,
  so it judges by its own screen: one line break goes before the quote, inside the same paste, when the text left of
  the cursor on its row holds a letter or a digit, or when the cursor sits directly after a character that is not
  blank — so an input wrapped onto a last row of punctuation alone gets one too. An empty input, whose prompt mark is
  followed by a space, gets none, and neither does the empty line after an earlier quote, where the cursor is at the
  start of the row.
- The quote is written as one paste. It is taken only while the program on the session's screen has bracketed paste
  mode on, which makes it read a paste as one piece: without it the quote's line breaks would arrive as Enter presses
  and send it line by line. With the mode off, Quote is disabled, saying under its name that the program is not
  accepting pasted lines.
- A quote the session can no longer take by the time it is written — the session stopped accepting input, or the
  program turned bracketed paste mode off, after the menu opened — is not written, and an error alert says the
  selection could not be quoted and that nothing was written to the input box, with the remedy to quote again once
  the cause has passed (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`). From the conversation
  view's own editing menu the alert speaks of that session not taking input. From the file viewer, Find in files
  preview or Report panel, it speaks of no session being ready for input. The selection stays in place and any
  quoting dialog stays open.

## Selecting with the mouse

A drag selects terminal text, except while the running program has mouse reporting on: then a plain drag goes to the
program, which may highlight and copy the text itself (Claude Code's fullscreen view and Codex do), but makes no
selection of the terminal's own. **Option-drag on macOS, and Shift-drag on other platforms, selects even under mouse
reporting.** On macOS an Option-drag therefore always makes an ordinary selection, never a column (block) one; on other
platforms an Alt-drag on a screen without mouse reporting selects a column.

Moving the pointer away to right-click keeps a selection made under mouse reporting: while the terminal holds a
selection, pointer motion with no button held is not reported to a program that follows all motion, since the report (in
the SGR encodings Claude Code uses) would clear the selection, so that program sees no hover until the selection is
gone. Typing, and a click or the wheel reported to the program, may still clear it.

The selection also survives the program re-asserting its modes, as Claude Code does whenever input reaches it after a
few idle seconds (a focus report as the window comes back to the front, say): output that only sets modes, leaving mouse
reporting as it was, leaves the selection where it was, unless a key, a paste, a press that cannot open the editing
menu, or a drag or the wheel reported to the program reached the terminal while that output was being parsed. A
re-assertion in the middle of a forced drag (Option-drag, or Shift-drag elsewhere) still ends the drag, keeping what it
had selected so far. The program does clear the selection when re-asserted mouse modes come in the same output as
anything else, such as text it redraws, when it switches to another mouse reporting mode, and when it switches between
the main and the alternate screen.

## Text a program copies

A program running in the terminal can put text on the clipboard with the OSC 52 escape sequence, as Claude Code does
with the text selected in its fullscreen view, and Codex with whatever it copies itself: a mouse selection (it copies on
select), `/copy` and its copy shortcut. Whichever selection the request names, the text goes to the one system
clipboard, that of the machine the window runs on, so a program's copy reaches it when the session's daemon runs on
another machine too. Codex sends its copies this way because of a variable its launch sets (see "Codex" in
`docs/product/per-agent-launch-specifics.md`) and also puts them on the clipboard of the machine it runs on; a Codex in
the plain launch (see "The plain launch" in `docs/product/launching-without-octoboards-additions.md`) copies only to the
latter, so on a daemon on another machine its copy does not reach the window's clipboard. Only writes are honoured:

- a request to read the clipboard is never answered, and a request to clear it is ignored;
- a request in output written before the session was attached is ignored: whatever opens each attach (the first paint
  of a running program, or the paint of an exited shell terminal's last screen), the saved output of a session without
  a process, and output still waiting to be drawn when the screen is reset, as on a switch to another session;
- where the platform has no clipboard nothing is put on it; the text is still offered to Copy in the editing menu, which
  falls back to the browser's selection copy.

A write the clipboard fails shows an error alert saying the text the program sent could not be copied, with the same
clipboard remedy as a failed Copy (see "Recovery and unexpected errors" in `docs/product/error-alerts.md`). A
browser's refusal of a copy the user did not just make (no recent gesture, or the page not focused) stays silent, so in
a browser that refuses every such copy (Safari) a program's copy can fail without notice; Copy in the editing menu, a
gesture of the user's, then puts it there.

## The menu offers what a program copied

The text of the latest honoured write stays on offer to the editing menu's Copy while the terminal has no selection of
its own; a selection in the terminal comes first. It is offered until the user turns back to the program or the screen
moves on: a key typed to the program (`Control-C` included), a paste, a press in the terminal other than a right-click
or, on macOS, a `Control`-click (a click, a drag, an Option-click), a reset of the screen (another session selected, a
reconnect, a fresh paint sent to a client that fell behind the output) or the terminal closing. Moving the pointer and
the right-click that opens the menu leave it on offer, as does the wheel while the program has mouse reporting on; on an
alternate screen without mouse reporting the wheel sends the program arrow keys, which drop it like any other key. The
program's next copy replaces it.
