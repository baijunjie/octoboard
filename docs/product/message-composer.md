# The message composer

An optional editor below the conversation view, where the user writes a whole message to the session's agent, places
images, files and mentions in it, and sends it in one piece, at once or onto the session's queue, without what
Octoboard or another session writes into the conversation view meanwhile getting in the way. The queue a message goes
onto, shared by every client, how and when the daemon sends what is on it, and how its messages are managed, are in
`docs/product/composer-queue.md`. The `@` picker and the skill picker are in
`docs/product/composer-mentions-and-skills.md`. The same editor, with its pickers and Attach files but without the
send controls, is the written field of a question in the Questions card (see "The written field" in
`docs/product/questions-card.md`).

## Turning the composer on

**Message composer**, a switch in Settings' General section, in its Conversation group (see "Message composer" in
`docs/product/general-settings.md`), is **off to begin with**. It is kept by each client for itself, never by the
daemon, so a phone can use the composer while the Mac uses the conversation view; in the desktop application each
window keeps its own, a remote daemon's window starting from the main window's choice (see
`docs/product/settings-the-client-keeps.md`). A configuration export that includes the General section carries it (see
"The settings a client holds" in `docs/product/settings-in-a-configuration.md`).

While it is on, the composer shows below the conversation view of the selected session, taking at most 60% of the column's
height, when:

- a session is selected and it is not archived (an archived session shows its history and no composer); and
- the daemon keeps a composer queue: a daemon that predates it (see `docs/product/composer-queue.md`) gets no composer,
  whatever the switch says.

The iOS app has no switch and differs in when the composer shows (see "In the iOS app" below).

**The conversation view still takes typing directly** with the composer on: answering an agent's menus, permission prompts and
questions still happens there. While the archive view covers the conversation view, the composer is covered with it and takes
nothing.

Turning the switch off ends every edit of a queued message under way in that window (see "Editing a queued message"
below).

## The editor

From top to bottom the composer holds the editor and a toolbar. **Attach files** starts the toolbar. The queue button,
**When to send** and the send button are at the end. While all of the toolbar's controls fit on one line, Attach files,
the queue button and When to send show an icon and text. Where they do not fit, these turn into icons together, each
with a tooltip; the send button, and **Cancel** beside it, always keep their text. What fits depends on the texts
themselves, not on a fixed width. Only where even the icons do not fit beside Attach files do the controls at the end
wrap onto a line of their own.

- **The editor**, named **Message**, takes the message's text, with a chip for each mention, image and file placed in
  it (see "Chips" below), and shows its Markdown as it reads (see "Markdown as it is typed" below); each line's
  direction follows its own text, code reading left to right. Its height is the user's (see "The editor's height" below). It is where `F6` lands in
  the composer (see "Moving focus between regions with F6" in `docs/product/moving-focus-between-regions.md`), and it is
  one tab stop, the chips in it included.
- **Attach files** opens the system's file picker, several files at once (see "Attaching files" below).
- **The queue button**, present when the session has queued messages, opens the list for managing them (see "The queue
  line" in `docs/product/composer-queue.md`).
- **When to send**, the gray button before the send button, shows the default mode's icon and name. Its tooltip reads
  "When to send", or, while the button is only an icon, gives the mode's name. It opens a menu with **Send now**, **When
  idle** and **Manual**, with the current choice marked (see "Send modes" in `docs/product/composer-queue.md`). Choosing
  another mode changes the default for every client. A failure raises an error alert saying when messages are sent could
  not be changed. A mode this build does not know leaves all entries unselected, with "When to send" in place of the
  mode's name, and a message sent meanwhile takes the daemon's default. While a queued message is being edited the
  button shows and sets that message's mode instead (see "Editing a queued message" below).
- **The send button**, labelled for what it does: **Send** for Send now, **Add to queue** for When idle and Manual, and
  for Send now while the session waits for the user (see "Sending a message" below), and **Save** while a queued
  message is being edited, with **Cancel** before it. Its tooltip names the button and the key that sends, and, while
  no queued message is being edited, explains a state that changes what sending does:
  - while the session waits for the user, that the agent is waiting for an answer in the conversation view, and, where
    the message would be queued When idle (Send now or When idle chosen), that it goes out after the user answers;
  - while the session has no process (interrupted), that queued messages wait until it is resumed and that sending now
    resumes it.

The session starting to wait for the user under the open composer is also said once by screen readers.

**Keys**: the **Send key** setting, in the Conversation group beside the composer's switch, chooses what sends, as the
send button does: **Enter** to begin with, with Shift+Enter starting a new line, or **⌘ Enter** on macOS and **Ctrl
Enter** elsewhere, with Enter starting a new line. ⌘ Enter (Ctrl+Enter) sends under either choice. Where Enter sends,
an Enter that cannot (nothing written, or a send under way) does nothing, and starts no new line. While the `@` picker
or the skill picker offers choices, Enter picks, whichever the choice; with none offered, Enter does what it does with
the picker closed. A
key pressed with Shift or Alt as well, or one an input method is composing with (the Enter that confirms a composition
included), never sends.

**Lists and quotes continue on a new line**: the key that starts a new line, in a Markdown list item or quote with text,
starts the next one with the same marks: the same bullet, the next number (the numbered items after it renumbered),
`- [ ] ` after a task, `> ` in a quote, and the marks of every list and quote it is inside (`> - ` after an item in a
quote); the spaces before the caret are dropped. On an empty item it takes one level of marks away instead: a nested
item becomes an item of the list around it, with that list's mark and next number, and an item at the top loses its
mark and indentation, ending the list there, the numbered items after it renumbered. In a quote, the key on an empty
quote line right after another ends the quote, both lines losing their marks; after a quote line with text it starts
another quote line. A lazy continuation keeps only the line's own `>` marks on the next line.
With the caret within an item's marks it starts a plain new line. A Backspace right after an
empty item's marks takes them all away at once, leaving the line at the item's own indentation, except where the line's
last mark is a quote's with other marks before it (a quote nested in another quote or in a list item, such as `>> ` or
`- > `): then only that quote's mark goes, so each press removes one level (`- > > `, then `- > `, then `- `, then an
empty line; on a later line of a quote, `>> `, then a blank line of the quote, then the quote ended). An empty line
whose last mark is a list item's (such as `> - `) loses all its marks at once. A Backspace right after a quote's only
character of text, where it follows the mark with no space (`>d`, `>>d`), puts a space in its place instead of deleting
it, so the line stays an empty quote (`> `, `>> `) for the next press to take a level away: emptying `>>dsa` and
`>> dsa` goes the same way. A line of code that only looks like marks is code, and Backspace deletes a character there.
Each is one undo step; none applies to a key an input method is composing with.

**Tab** in a list item moves it a level in, under the item before it (its mark under that item's text, its own lines
and nested items with it), and **Shift+Tab** a level out; with a selection, every item it touches moves, and numbered
lists are renumbered (a nested one from 1). Each move is one undo step. Outside a list item Tab and Shift+Tab move focus
on, as in any text field; in a list item, **Escape** then Tab does. While the `@` picker or the skill picker offers
choices, Tab picks; a Tab an input method is composing with is the method's.

**Undo** takes back the user's own edits, a chip counting as one character and a picked mention as one step. What the
composer puts in or takes out itself — what was sent leaving the editor, a queued message loaded for editing, a Quote
appended — is not undone. The undo history starts afresh for each session's text as the user moves between sessions,
as an edit of a queued message begins or ends, and once a message is sent or saved, so an undo never brings back what
went.

**The editor's height** is set by dragging the handle on the composer's top edge (a thin accent line shows on hover and
while dragging), as the sidebar's width is: dragging up grows the editor. The smallest height is one line and the
largest half of the window's height, held as the window is resized; three lines to begin with, and a double-click on the
handle returns to them. The handle takes the arrow keys as the sidebar's does (Up grows, Down shrinks, Shift for larger
steps, Home and End for the bounds). The height is kept by each client for itself and is not in a configuration export.

**The text being written is the window's own.** It is kept per session while the user moves between sessions, and
while the composer is turned off and on again; it is not on the queue, no other window or client sees it, and reloading
the window loses it, chips and all.

## Markdown as it is typed

The editor shows Markdown as a reader sees it, as it is typed: headings larger, bold, italic and struck text, inline and
fenced code on a code background, list items with their bullet, number or task box (ticked or not) in one column, which
a number of three or more digits widens for its whole list by the digits past two, and nested items indented by level,
one fixed step a level (up to four) plus what the lists around them are widened by, however many spaces were typed, the
typed spaces hidden (behind a quote's marks they show as typed), wrapped lines starting under the item's mark, quotes
behind a rule (one rule per level of a quote inside a quote, up to three), links by their text, and a bare web or email
address in the link colour. Inline elements follow CommonMark with GFM's strikethrough and bare links, subscript
(`~a~`), superscript (`^a^`) and emoji shortcodes (`:a:`), read across a paragraph's lines. A task box is named as done
or not done for screen readers; it is drawn, not pressed.

**A line's leading marks** — a list item's mark, an ATX heading's opening `#`s, a quote's `>` — are drawn or hidden
always, on the caret's line too, so the line's text stays where it is as the caret comes and goes:

- a list item's mark is drawn from the moment the space after it is typed;
- a heading's opening `#`s are hidden from the moment the space after them is typed; until then they show as typed
  plain text, the line not drawn as a heading;
- a quote's `>` needs no space after it, as CommonMark reads it: it is hidden, with the space after it if there is one,
  once a space or text follows it. A lone `>` (or `>>`) on what would be a quote's first line, nothing after it, reads
  as typed plain text, focused or not, until a space or text follows; on a later line of a quote it is a blank line of
  the quote. A line with no `>` of its own under a quote, which Markdown would take into the quote (a lazy continuation
  line), is drawn as a line of its own, outside the quote, with no rule and not indented, as the agent is sent it (see
  "Lines as they are sent" in "Sending a message"). Its text and links keep their ordinary colours. A line with
  only the outer mark keeps only the outer quote. Soft wraps keep the whole source line's quote styling. A quote's
  marks on the lines of a fenced code block inside it are hidden as well.

**A line of `-`s or `=`s right under a line of text** is that text's setext heading underline, as CommonMark reads it,
and the text above is drawn as a heading (level 1 for `=`, level 2 for `-`); the underline is hidden as "Other marks are
hidden where the caret is not" below says. While the editor has focus, two kinds of line just typed under a line of text
read as the start of a list item rather than part of the text above:

- an empty list item, its mark and space with nothing after them (`- `, `1. `), on the caret's line: its mark is drawn
  at once, and the line above stays plain text until the item has text;
- a lone `-` with the caret right at its end: the `-` shows as typed plain text and the line above stays plain. Once the
  caret leaves that line or the editor loses focus, the text above is drawn as a level-2 heading. A longer run of `-`s
  (`--`, `---`), or `=`s, makes the heading at once.

Both hold inside a quote too, nested quotes included: under a quoted line, `> -` or `> - ` keeps that line plain the
same way, the quote's marks on the item's line hidden as on the quote's other lines.

The caret never rests in a line's leading marks: put there (a click, Home, a line up or down), it goes to the start of
the line's text, and the arrow toward the line's start (Left, or Right in a right-to-left line) from there goes to the
end of the line before.

**Backspace right after a line's leading marks** takes away what the line visibly loses:

- after a heading's opening `#`s and their space, them, the line left a paragraph;
- on the first line of a quote (the innermost quote at the caret starting on that line), one level of its marks, so
  `> a` then `> > b` becomes `> a` then `> b`;
- on a later line of the innermost quote at the caret, the marks and the line break, joining the line to the one above;
  where the line above is a blank line of the quote, that blank line goes instead, the line keeping its marks. On the
  first code line of a fenced code block inside a quote nothing is deleted: the caret goes to the end of the opening
  fence;
- after the marks of an empty list item or quote, all of them, or one level where the last is a nested quote's; after
  a quote's only character of text with no space before it, a space in its place (see "Lists and quotes continue on a
  new line" above).

With a selection, Backspace deletes the selection, marks or not.

**Other marks are hidden where the caret is not.** While the editor has focus they show to be edited, element by
element:

- an inline element's marks (`*`, `_`, `**`, `__`, `~~`, backticks, a link's brackets and its target, title or label, an
  autolink's angle brackets, an escape's backslash) while the caret or a selection is in the element or at its edge, so
  a space typed after a closing `**` hides both;
- a heading's closing `#`s, a setext heading's underline and a rule on the lines the selection touches, and a fenced
  code block's fences while the selection is in the block.

A mark that shows, revealed or not hidden at all, is in the secondary colour where it is a heading's `#`s or underline,
a list item's mark, an emphasis, strikethrough, code, subscript (`~`) or superscript (`^`) mark, a hard break's
backslash, an autolink's angle brackets, or a table's pipes and delimiter row. A mark inside a link or an image is in
the link colour instead, on the desktop and in the iOS app alike: a link's brackets and its target, title or label, and
an image's marks and source. Inside a quote everything takes the quote's secondary colour, on both, a link's, an image's
or an address's text and marks still underlined. Outside a quote, an escape's backslash and a revealed rule's `---` are
in the text's colour, as is a lone `>`, `#` or `-` before its space is typed, which is not a mark yet. A revealed mark
keeps its element's weight and italic.

While the editor has no focus, every line reads rendered. Images (their marks and source show, in the link colour) and
HTML are not rendered; a table shows as its text, each cell's inline elements styled and its pipes and delimiter row in
the secondary colour. The rendering holds still while an input method composes. It changes only how the text looks: the
text, what is copied and the message sent are the Markdown source, and nothing inside a chip is styled by the Markdown
around it.

## Chips

A mention, and an image or a file placed in the message, stand in the editor's text as **chips**: each is one unit for
the caret, selection, deletion, copying and undo. A chip is at most about 192 px wide. Its glyph and text use the
accent tint. The text fades where it is clipped.

| Chip | Shows | Tooltip | Sent to the agent as |
|---|---|---|---|
| A file mention | the file's type icon and its name | its path relative to the project's root | that path, bare, or in single quotes as a POSIX shell quotes it where it holds whitespace, so a session working in a worktree reads the same file on its own branch |
| A directory mention | a folder and the directory's name | its path relative to the project's root | that path, quoted as a file's is |
| A session mention | a message glyph and the session's title as it now reads (the title it had when picked, for a session the window no longer knows) | the full title | the session's id alone, which an agent can pass to Octoboard's session tools |
| An image | an image glyph and its path on the daemon's host | the path in full | an attached image, at its place among the text where the agent can take it there, otherwise before the text (see "Sending images with a message" in `docs/product/slash-commands-and-image-messages.md`) |
| A file | the file's type icon and its path on the daemon's host | the path in full | its path, bare or quoted as a mention's is, where it stands |

While an image or file is being attached, its chip shows a spinner and the file name. Once the path is available,
the chip and its tooltip show that path, with the home directory shown as `~` on macOS and Linux. A long path
fades at the left edge of the chip, keeping the end of the file name and its extension visible.

**A press on an image or file chip opens it in the file viewer** (see `docs/product/file-viewer.md`), read from the daemon's host
by its path as a path link in a terminal is, keyboard focus going back to the editor as the viewer closes; with the caret
beside the chip, **⌘⇧O** on macOS (**Ctrl+Shift+O** elsewhere) does the same. A chip whose file is still on its way
opens nothing. A press on a mention's chip places the caret beside it.

**Screen readers are told the chip beside the caret**, since the editor's own reading of a caret move does not name it:
as the caret comes to rest next to a chip with nothing selected, an image's or file's name and that ⌘⇧O opens it (that
it is being attached while it is still on its way; its name alone where the window cannot view it), and a mention's
name alone (a session's current title). Where the caret reached the chip as focus came to the editor, it is said once
the editor's own focus reading has had its time, about 1.5 seconds later; a later caret move is said at once, a newer
chip replaces one still waiting, and nothing is said twice for one caret move.

**Copying and pasting chips.** Copying or cutting a selection with chips puts both the chips and plain text on the
clipboard. The text expands each chip to what it sends, using the path of an image or file or its name while it is
still being attached. Pasting into any session's composer on the same host and daemon at the same address restores
the chips in place, even after a reload. Mentions stay as they were and file chips keep their paths. An image or file
still being attached when copied is left out.

If the receiving agent takes images, each paste saves a separate copy of each image for that session, even when
pasting the same image twice. Sending waits for the copies to finish. If an image cannot be read, the composer
removes its chip, keeps the rest of the paste and reports all unreadable images in one alert. If the agent takes no
images, each image becomes a file chip with its original path.

Anywhere else — another application, a session on another host, or a window that reaches the daemon at another
address, such as the desktop application's window and a browser tab — the paste takes the plain text.

Queued messages and the message history show the same chips, display only: there a chip opens nothing (see "The queue
line" in `docs/product/composer-queue.md` and "What the history lists" in `docs/product/session-history.md`).

## Sending a message

The message sent is what the editor holds, in order, with its leading blank lines and its trailing whitespace dropped,
indentation kept. The send button and its key do nothing, the button being unavailable, while there is neither text nor
an image or file chip, and while a placed image or file is still on its way to the daemon. A message carries any number
of images.

**A lone slash command goes as a command**: text that is one line starting with `/` and a name that holds no second
`/`, optionally followed by arguments, with no image or file placed in it, goes as a slash command for the agent to run
where its agent takes slash commands (see "Sending a slash command" in
`docs/product/slash-commands-and-image-messages.md`), and as text otherwise.

**Lines as they are sent.** Each line ended with Enter is its own line in the editor, while Markdown joins lines no
blank line sets apart: two lines of text into one paragraph, a line under a quote or a list item into it. So that the
agent reads the message as the editor shows it, a blank line is put between two lines of different blocks as the message
is written to the agent: between lines of text, and between a quote or a list and a line under it without a `>` or list
mark of its own. A quote's lines, a list's items and the indented lines under them, a table's rows, a fenced code block
and a heading's underline stay together, and a line under a nested quote that keeps only the outer `>` is set apart by a
`>` line. The editor never shows the added lines: the queue keeps the message as it was written, so editing it brings
back the same text (see "The composer queue" in `apps/daemon/PROTOCOL.md`).

**While the session has unanswered questions**, a line for the agent naming them follows a message that is not a slash
command as it is written to the agent; the editor and the queue keep the message without it (see "A message from the
user while the set is unanswered" in `docs/product/questions-card.md`).

Sending hands the message to the session's queue with the chosen mode: with Send now it goes to the session's message
delivery at once; with When idle or Manual it joins the end of the queue (see "Sending a queued message now" and "Send
modes" in `docs/product/composer-queue.md`). This works for a session with no process too: a queued message waits for
it to be resumed, and Send now resumes it. While the session waits for the user, whose delivery would refuse a message
sent now, Send now queues the message When idle instead, so it goes out once the user has answered and the session is
idle; the session's default mode stays Send now. While a send or save is on its way the editor stays read-only for
that session, even after switching away and back. The same window can still send from another session. Once the
daemon has taken the message, what was sent leaves the editor. Text that Quote or Add as context added meanwhile (see
"Text from elsewhere: Quote and Add as context" below) stays. A refusal leaves everything in the editor, so nothing typed is lost,
and raises an error alert saying the message could not be sent, with the reason (see "The error alert" in
`docs/product/error-alerts.md`).

## Attaching files

Images and files go into the message where the user puts them: picked with **Attach files**, pasted into the editor, or
dropped onto the composer, which shows the same drop target as a terminal while a drag over it would be taken (see "The
drop target" in `docs/product/dropping-files-onto-a-terminal.md`); a composer covered by the archive view takes no drop.
Each becomes a chip at the caret, in place of any selection, those of one pick, paste or drop one after another in that
order, and is sent at that place among the text, an image wherever the agent can take it there (see "Chips" above).

**Attach files** leaves a space after each image or file chip, as does pasting an image. The caret moves past
the space so the user can keep typing. The editor reuses a space immediately after the caret or selection and
leaves line breaks intact. Chips copied from the editor keep their original spacing.

- **A file dropped in the desktop application's main window**, whose daemon runs on this computer, is taken from where
  it is on this computer:
  - an image, by its name's extension a PNG, JPEG, GIF or WebP, for a session whose agent takes pasted images, is
    placed as an image of the message, as one picked with Attach files is: its chip shows at once with a spinner while
    the image is read from this computer through the daemon (one image at a time) and then sent to the daemon as a
    picked file is (see below). An image that cannot be read, is empty or is larger than 10 MiB is placed by its own
    path instead, as any other file;
  - any other file, and an image for a session whose agent takes none, is placed by its own path on this computer, as
    a file the message names; nothing is uploaded.
- **Every other file** — a file picked or pasted in any window, or dropped in a remote window or a browser — is sent to
  the daemon as a file dropped onto a terminal in a remote window is, one at a time in the window's queue of uploads
  (see "How each file is sent", "Files refused" and "One file at a time" in
  `docs/product/dropping-files-onto-a-terminal.md`): a PNG, JPEG, GIF or WebP image of up to 10 MiB, for a session
  whose agent takes pasted images, is saved as an image of the message, which the agent takes as an attached image;
  any other file is placed and named by its path. A session with no process takes them too (see "Files of queued
  messages" in `docs/product/composer-queue.md`).

In the desktop application, a paste into the editor that carries neither a file nor text (a screenshot copied to the
clipboard) places the image the system clipboard holds, for a session whose agent takes pasted images, and is then
sent as a pasted image file is: its chip shows at once; a clipboard holding no image takes the chip away again without a
word, and a clipboard that could not be read takes it away and raises the same error alert as a failed paste into a
terminal. A browser never reads the clipboard this way, and a session whose agent takes no images leaves such a paste
to the editor.

If an upload fails or is cancelled, the editor removes the chip and any space it added directly after it.
A space the editor reused stays in place. Failures are reported as for dropped files, with one error alert for
several files refused from one pick or drop. An image or file whose chip the user deletes stays with what
is being written, so an undo brings its chip back, but while its chip is not in the text it is neither sent nor waited
for.

How the message's segments are stored with it is in "Requests and events" in `docs/product/composer-queue.md`, and how
its images reach the agent in "Sending images with a message" in `docs/product/slash-commands-and-image-messages.md`.

## Editing a queued message

**Edit**, in a queued message's menu in the queue popover (see "The queue line" in
`docs/product/composer-queue.md`), offered while the composer is on in the window, puts the message in the editor as
it was written — its text, its mentions as chips and its images and files as chips where they stood — names the editor
**Queued message**, closes the popover, moves keyboard focus to the editor and marks the message's row as being edited;
the new message that was being written is set aside until the edit ends. Editing another message ends this edit first
as Cancel does, the set-aside message staying aside.

- **A message waiting to go When idle is held as Manual while it is edited**, so the daemon does not send it
  half-changed; its mode comes back when the edit ends. During the edit, When to send offers only **When idle** and
  **Manual** and shows the mode the message is to wait in once the edit ends, as the message's menu does; choosing one
  in either is recorded, shown in both, and applied when the edit ends, by Save or Cancel. Send now and **Transfer to**
  are unavailable on the message being edited.
- **Save** stores what the editor holds to the queued message, ends the edit and brings the set-aside message back,
  followed by anything added to the editor while the save was on its way. A refusal raises an error alert and keeps
  the edit unless the message has changed or left the queue.
- **Cancel** ends the edit without saving and brings the set-aside message back.
- **A message that leaves the queue during the edit** — sent, withdrawn from another client, or dropped — ends the edit:
  what the editor holds stays, as a new message after the set-aside text. While a save is on its way the edit does not
  end this way: the save's answer ends it, taking out what it sent, and only a refused save leaves the edit to end as
  here.
- **A message holding content this client cannot read** — a segment of a kind, or a mention of a kind, that a newer
  daemon or client wrote, or a segment that is not whole — cannot be edited, since a save writes the message back from
  what the editor holds and would drop that content. Its Edit is unavailable, with the reason that it holds unsupported
  content under its name and, as its description, that the message holds content this version of the app cannot show,
  which an edit would lose (see "How such a control behaves" in
  `docs/product/controls-unavailable-for-a-reason.md`). Send now, Withdraw, Transfer to, the moves and the two modes,
  which do not rewrite the message, stay as for any other message.
- **A message changed elsewhere.** When the window sees that the message's content or command flag has changed,
  the edit ends as for a message that leaves the queue. The local edit stays as a new draft after the set-aside
  text. The replacement keeps its current mode, so ending the edit cannot switch it to When idle. If the replacement
  holds content this client cannot read, the mode comes back as on Cancel unless the daemon has refused the save
  for a conflict. A change of mode alone does not
  end the edit. For a change that reaches the daemon before the window sees it, see "Requests and events" in
  `docs/product/composer-queue.md`. The user is told in a toast, which assistive technology reads
  once, that the message was changed elsewhere and the edit is kept as a new message. The change usually comes from
  another window the user is in, so the toast waits until this window has been in front and focused for about 1.5
  seconds, starting over each time the user comes back, rather than timing out unseen; it is told only in that
  session's composer, so after a switch to another session it waits for the user to come back to this one.
- **Turning the composer off** ends the window's edits as Cancel does, except for changes elsewhere as above.
  If a save is still on its way, the window waits for the reply before restoring the mode. On a conflict the
  replacement keeps its mode and the local edit is kept in the new draft, even if another edit has since set
  that draft aside.

## Text from elsewhere: Quote and Add as context

While the composer shows for the session the window shows, the actions that write into a session's input write into
the composer instead of the conversation view, without sending anything:

- **Quote** in the conversation view's editing menu (see "The editing menu" in
  `docs/product/terminal-copy-paste-and-selection.md`) writes its block quote into the composer. When the menu closes,
  keyboard focus moves to the composer's editor unless the user has already moved focus elsewhere or opened another
  menu. Quote is offered whenever there is text to quote, whatever the conversation view could take.
- **Quote** in the file viewer's text menu and the Find in files preview (see "Selecting and copying" in
  `docs/product/file-viewer.md`) writes its block quote into the composer of the session the window shows; once the
  dialog has closed and the conversation view is uncovered, keyboard focus goes to the composer's editor. It is offered
  whenever text is selected.
- **Quote** on a report page (see "Selecting and quoting report text" in `docs/product/report-panel.md`) writes
  the selection into the composer and focuses its editor, uncovering it if necessary. This Quote and the file viewer's
  and preview's also collapse a Questions card that covers the editor (see "Clearing what covers the conversation view's
  area" in `docs/product/right-pane-panels.md`).
- **Add as context** on a file or folder of the Files mode (see "A row's actions" in `docs/product/project-pane.md`)
  writes the entry's path as text, relative to the project's root and quoted as a file mention's path is sent.

The quote is built as everywhere (see "What Quote writes" in `docs/product/terminal-copy-paste-and-selection.md`), but
the rules that read the conversation view's screen and its bracketed paste mode do not apply. What is written goes at
the end of the composer's text, on a line of its own: after a line break where the text does not end with one; a
composer holding only whitespace is replaced. A caret at the end of the composer's text, an empty one included, moves to
the end of what is written, so the user goes on typing under it; a caret elsewhere stays where it was. It is written
also while the composer is not on screen, and is there when it next shows.

## In the iOS app

The iOS app's composer puts messages on the same queue and follows this doc and `docs/product/composer-queue.md`, with
these differences:

- **When it shows**: the composer sits below the conversation view for a session with a process and for an
  interrupted session whose daemon keeps a composer queue. The composer holds the queue controls. An archived session
  shows read-only history.
- **The "kept as a new message" toast** (see "Editing a queued message") waits until the app is active and no error
  alert is showing, then a short moment (about 1.5 seconds), instead of waiting for the window to be attended.
- **A queued message changed elsewhere to content the app cannot read** while it is edited keeps its current mode, as
  one the app can read does: the app never puts back When idle, which could send content it could not check, so a
  message held as Manual for the edit stays Manual until someone chooses its mode or sends it.
- **Against a daemon that predates the queue** the composer stays, for a session with a process: each message is sent
  at once, as `send_message` sends one, a lone slash command as `send_command` sends one where the agent takes slash
  commands, with no queue, no When to send and no note on the session's state.
- **Attaching** uses the **Attach** menu for the photo library, the camera and Files. In messages and written
  answers, the photo library lets you pick up to 10 items at a time. When the daemon accepts files, you can mix
  photos and videos in one selection. Otherwise the picker offers only photos. Videos go as files and Live Photos
  go as photos. Chips appear immediately in the order the picker returns the items. While any chip in
  the text is still waiting for its item to load or upload, you cannot send the message, save the edit or
  submit the answers.
  The **Paste** button is enabled only when the clipboard holds an image. Tapping it requests the image,
  and iOS may ask for permission to paste. Image actions appear when the agent takes images
  or the daemon takes files. The Files option requires a daemon that takes files. The **+** button appears
  only when the session accepts images or files.
  In messages and written answers, the field’s Paste command also accepts images when the clipboard has
  neither a usable composer clip nor text. Pasted images appear in clipboard order. The **Attach** menu and
  image pastes follow the spacing rule in "Attaching files" above. An image in a format other than PNG, JPEG,
  GIF or WebP is converted before it is attached, to JPEG from the library or the camera
  and to PNG from the clipboard. A file starts going to the daemon as soon as it is attached, two files and two images
  at a time on a connection, its chip placed at the caret (at the end of the text where the field is not on screen or a
  message is on its way), showing a ring of how much has arrived while it is on its way. A file whose chip is deleted
  stays, as on the desktop, its upload going on; once a message is sent or a queued message saved without its chip,
  it is dropped and its upload stopped, and one refused while its chip is not in the text leaves without a word. An
  image past the tenth of a message goes as a file named by its path, where the daemon takes files, rather than
  holding the send back.
- **The editor** renders Markdown as it is typed and holds chips as above. Quote rules (up to three), list
  markers, task boxes, thematic breaks and code backgrounds follow the laid-out lines as the text wraps and scrolls.
  Sizes follow Dynamic Type. The field clips at its edge, so a number cannot reach out of its column as on the desktop:
  a list's column widens by as much as its longest number needs past it, from two digits in practice, for the whole list
  and for what is nested in it, by the desktop's rule otherwise. Hidden fences and setext underlines keep their source
  line breaks with their height collapsed. Other differences from the desktop remain: a pasted U+2028, U+2029 or U+0085
  is drawn as a line break, though Markdown reads it as part of its line, where on the desktop it depends on the browser
  engine: in WebKit (the macOS app, Safari) U+2028 and U+2029 break the line and U+0085 does not; in Chromium (the
  Windows app, Chrome, Edge) none does; HTML blocks and link reference definitions are read as paragraphs, so text in
  them is styled as Markdown, a line after an HTML block starts its own block (a list item, a quote), and a definition's
  label is drawn as a link with its brackets hidden and its target is in the link colour only where it is a bare address
  or an autolink (an autolink's address alone), where the desktop shows the definition as typed, its label, brackets
  included, and its title in the text's colour, its `:` in the secondary colour and its target, `<…>` included, in the
  link colour; Tab and Shift+Tab move list items only from a hardware keyboard, and outside a list item are the system's
  own; on a quote line inside a list item (`- b` then `  > c`), Tab and Shift+Tab move the item's lines with the quote's
  mark staying at the item's text, where the desktop moves the quote's text and leaves the mark where it was; a chip
  shows a generic document glyph for a file rather than its type icon, and a ring rather than a spinner while its file
  is on its way. A tap on an image or file chip opens it in the file viewer in a sheet, without raising the keyboard,
  keyboard focus going back to the field as it closes; there is no shortcut for it. Undo is the system's and works as on
  the desktop, except that a file removed for good (with VoiceOver's Remove or Cancel, or refused on its way while its
  chip is in the text) starts the history afresh. Copying and pasting chips works as on the desktop between the app's
  composers of sessions on the same host of the same device; anywhere else the paste takes the plain text. VoiceOver
  reads the field's text with each chip by its name, and is told the chip beside the caret as on the desktop; in place
  of the shortcut, its actions on the field offer **Open** for an image or file chip beside the caret whose file has
  arrived, and **Remove**, or **Cancel** while its file is on its way.
- **The @ picker and the skill picker** float above the composer, each list that has rows under its heading, the first
  row marked; a tap picks a row, Return picks the first, and a close button dismisses the picker until the mention is
  typed again.
  They offer what the desktop's offer, in its order (see `docs/product/composer-mentions-and-skills.md`): the sessions,
  each row naming where the session is, then the files, led inside a folder by that folder itself with its
  **This folder** note.
- **Queued messages** are listed with their chips in place, display only. Edit is unavailable only for a message with a
  kind of segment or mention the app does not know; it can still be sent now, moved, given a mode and withdrawn, and
  the app never sends it back changed. While the save of an edit is on its way, Edit is also unavailable on the other
  messages, as Cancel is on the edit, until the save's answer ends or keeps the edit.
- **Transfer to** lists each session by its title, without its agent's mark, over a second line naming its agent and
  account, which also tells sessions sharing a title apart; VoiceOver reads both.
- **Sending**: no key sends; Return starts a new line (continuing a list or a quote as on the desktop), and the field
  grows to five lines, fewer where the view the
  composer is in is short (a phone on its side with the keyboard up, the largest text sizes), so the composer stays on
  screen and the conversation keeps a row above it wherever the composer at its least (one line of text, the action
  row and any queue count, edit label or session state note above the field) leaves that room.
  An interrupted session's "Not running" card keeps
  its place over the terminal. It shows its sentence and Resume on one row where space is tight. Where neither form
  fits while the keyboard is up (a phone on its side) it steps
  aside, the composer's note saying the session is not running, until the keyboard is lowered. With the keyboard down
  it always shows, on one row at least. While the session is working,
  **Stop** interrupts its turn (see "Who can interrupt a turn" in
  `docs/product/interrupting-turns.md`).
- **A refused send** — Send, Add to queue, or a message sent at once to a daemon without the queue — leaves everything
  in the editor. The banner at the top of the conversation view shows the reason until the user dismisses it,
  edits the draft or sends again. A refused Save and failures of a queued message's actions or of When to send
  raise the error alert as above.
- **Notices about the session** share that banner with the refusal, waiting messages and standing notices (see
  "The banner" in `docs/product/standing-session-notices.md`). The app keeps one ordinary notice per code until
  withdrawn or dismissed. While a refusal is visible it covers any notice of the same code. When both report the
  same failure, VoiceOver announces it once, even if editing the draft then leaves the notice visible. A failed
  retry can be announced again.
  A notice that hands back text the user would otherwise lose, such as the draft of `draft_discarded` or
  `message_sent_with_draft`, raises the error alert. It names the session, shows the text under its label with
  **Copy**, and waits for acknowledgement, one alert at a time. A notice about a message back in the queue stays
  in the banner because its row keeps the text. So do `message_not_taken` and `message_not_delivered`, which the
  daemon withdraws when it learns the message was sent.
  A failure notice, or a warning to acknowledge (see "Notices to acknowledge" in
  `docs/product/error-alerts.md`), about a session that shows no
  composer, such as `queued_message_discarded` for an archived session, raises the error alert. Any other notice about such a session shows as a toast titled with where the session
  is — its project, or the workspace whose hub session it is — with the notice under it, and dismisses itself after
  about 5 seconds; it is not kept for the composer, and the notice being withdrawn later does not take a toast already
  shown away.
- **When the agent waits for an answer**, VoiceOver announces the prompt and the Send button's hint directs the
  user to the conversation view. The composer reserves no visible row for this reminder.
- **The queue button** shows the count above the field or, when height is tight, among the toolbar controls.
  VoiceOver announces count changes. The sheet lists messages in queue order with up to two lines of preview,
  collapsing whitespace only in the preview. Tap the preview or choose **View** to read the original. **Send now**
  sits beside the preview. **Withdraw** is in the message menu and remains available during delivery until the
  daemon refuses it. With multiple messages, drag the native handles or choose **Move earlier** or **Move later**.
  Each move updates the session's queue for all clients. Edit returns to the composer. The sheet closes when the queue
  empties. After Send now, Withdraw or Transfer to, VoiceOver moves to the menu of the row now in its place,
  the preceding row's menu if it was last, or the field when the queue empties.
  **Hide keyboard** is reachable by VoiceOver and Switch Control.
  The note that the session is not running scrolls within its share of a short view.
- **The editor** fills the width of a single card above a row of controls. Opening the keyboard or changing
  the available actions leaves the field's width unchanged. The row starts with **Attach**, **Paste**,
  **Terminal shortcuts** and **Hide keyboard**, in that order, omitting unavailable tools. The shortcut
  button stays highlighted while shortcuts are on. **Send** or **Add to queue** ends the row, preceded
  by the send mode menu when available. During a queue edit, **Cancel** replaces the mode menu and **Save**
  replaces the send action.
  While the session is working, **Stop** takes the last spot when the draft is empty and sits beside the
  primary action when there is a draft or a queue edit.
- **Text from elsewhere**. **Quote** in the conversation view's editing menu writes into the composer and focuses
  the field. The app has no Quote into the terminal. For project files, the selected session must belong to that
  project and have a composer. **Add as context** in a file or folder's menu in the Files panel appends its path
  to the draft. VoiceOver announces the addition. **Quote** in the file viewer's selection menu appends the selected
  text as a block quote, closes the viewer and places keyboard focus at the end of the draft.
  After either action, a panel covering the session closes to show the draft. A panel beside the session stays open.
  This also applies to files opened from links in the Terminal panel. If the selected session has changed, the app
  leaves the current session and its panel in place.
