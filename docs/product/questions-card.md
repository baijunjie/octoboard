# Questions card

A session asks the user for everything it needs from them — decisions to make and values to fill in — with its
`ask_questions` tool, and the user answers in the **Questions card**, a card floating at the top of the selected
session's conversation view, which the user can collapse into a one-line banner. The card shows the set one question to
a page; the answers go back into the session as one message. While the questions wait for an answer the session shows
*waiting for the user*, the raised hand, without the session itself being held.

A report page takes no input: the Report panel only shows reports, and a page stored with a form before shows it read-only
(see "Pages stored with a form" in `docs/product/report-page-components.md`).

## Asking: the `ask_questions` tool

Every session is offered `ask_questions`: a hub session, a project coordinator, independent or with a parent, and a
worker (see "The hub session's tools" and "Project coordinators' tools" in `docs/product/hub-orchestration.md`). It
takes `questions`, in the order the user answers them, each a **question**: a title, a description and images over one
or more fields the user fills in together on the question's page.

| Property | What it is |
|---|---|
| `title` | The question the user reads, drawn as its page's heading. |
| `description` | Optional; Markdown under the title, the context the user needs to answer. |
| `images` | Optional; `{ file, description }` items, the images shown with the question, in order. |
| `visible_when` | Optional; shows the question only for the answers that need it (see "Conditional display" in `docs/product/question-fields.md`). |
| `fields` | One or more fields, in the order the user fills them in: a `choice`, or any of the report form's input fields, `text`, `textarea`, `number`, `date`, `time`, `datetime`, `radio`, `select`, `checkboxes`, `toggle` and `slider` (see `docs/product/question-fields.md`). |

**A question that is a single choice** can also be given in a **short form**, without `title` and `fields`: the
choice's own properties (see "The choice field" in `docs/product/question-fields.md`) with no `type`, its `label` being
the question the user reads, plus the question's `images` and `visible_when`.

```json
{ "questions": [
  { "name": "backup", "label": "How often should backups run?", "note_label": "Anything to add?",
    "options": [
      { "value": "nightly", "label": "Nightly", "description": "One copy a day; the default for most projects.", "recommended": true },
      { "value": "hourly", "label": "Hourly", "description": "More copies, more disk." } ] },
  { "title": "Release", "description": "The release this backup policy ships in.",
    "fields": [
      { "type": "text", "name": "version", "label": "Version", "pattern": "\\d+\\.\\d+\\.\\d+", "required": true },
      { "type": "select", "name": "channel", "label": "Channel",
        "options": [{ "value": "stable" }, { "value": "beta" }], "default": "stable" } ] }
] }
```

A set holds **1 to 50** questions and at most **200** fields over all its questions, a choice field and a question in
the short form each counting as one; there is no limit on the fields of one question. Field names are unique over the whole set (see "Every field" in
`docs/product/question-fields.md`).

**Images** are local files on the daemon's host, read and embedded when the set is asked, so a later change to the file
shows nothing new. A file is found and checked by the rules of a page's local image files (an absolute path, one under
`~/`, or one relative to the session's working directory; the same formats and the same refusals; see "Local image
files" in `docs/product/report-page-components.md`). A set holds at most **30** images over all its questions and must fit
in the **2 MiB** of a request, images embedded. The `description` is the image's caption and its accessible name.

The call **returns at once** with `{ "question_set": <id> }`; the answers arrive later as a message (see "The answers
message" below). A call that breaks a rule (see "Checking a set when it is asked" in `docs/product/question-fields.md`),
or names a file that cannot be read, is refused as a whole: the refusal names the place by its path, such as
`questions[1].fields[0].pattern`, and quotes the schema of the part it is wrong in — a question, a question in the short
form or the field's kind — and the session's set is left as it was. An archived
session cannot ask.

The tool's description and the guidance on asking the user (see "The guidance on asking the user" in
`docs/product/launching-agents.md`) tell the session to collect every input from the user with it, to give each decision
a question of its own and put related values in one, to ask what several buttons would have asked (approve or reject,
say) as one single-choice question, to tell the user briefly in the conversation that the questions are in the
Questions card, to wait for the answers as a message, and to put every open question into one call. To change
questions still unanswered it calls `ask_questions` again with the whole new set, which keeps what the user already
entered for the fields that keep their name and kind (see "One unanswered set per session" below). For when to
replace or withdraw the set, see "A message from the user while the set is unanswered" below.
A session that reports to a parent is told, where a round of work ends with its questions unanswered, to say so
in its report and list it as an open item, so that the report does not archive it and withdraw them; its parent does
not answer them.

## Withdrawing: the `withdraw_questions` tool

Every session offered `ask_questions` is offered `withdraw_questions` beside it. It takes no input and withdraws the
caller's unanswered set, as any withdrawal does: the card and its banner go in every window, and what the user had
entered in it is dropped.

| The caller's set | Result |
|---|---|
| Unanswered | `{ "withdrawn": "<id>" }` |
| None | `{ "withdrawn": null, "message": "no question set is pending" }`, not an error; nothing changes |
| Its answers being submitted | Refused in words, naming the set: the answers are on their way as a message. The set is left as it is |

## A message from the user while the set is unanswered

Octoboard asks the agent to **review the open questions before acting on a new user message**. Sending a message
does not automatically change the card. The agent decides which questions the message answers and which decisions
must wait for further work.

- If no question needs an answer now, call `withdraw_questions` immediately.
- If only some questions still need answers now, call `ask_questions` with just those questions, including any
  unrelated ones. If all still apply, leave the set alone.
- Ask a deferred question again only if the decision is still needed after the work and checks are complete.
  For example, if the user requests changes while a merge question is open, remove that question before making
  the changes.

When a set is unanswered and its answers are not being submitted, the message composer (see
`docs/product/message-composer.md`) and the `send_message` request deliver a reminder to the agent **as one line
after a blank line at the end of the message**. It gives the guidance above first, then names the pending set and
the two tools as the session's agent sees them.

- **The message stays the user's**: the note ends it and carries no header (see `docs/product/message-headers.md`),
  and the history shows the message with the note as its last line (see `docs/product/session-history.md`).
- **A slash command gets no note**: a message whose first segment other than an image is text beginning with `/`. One
  that begins with a file or a mention gets it.
- **A queued message** gets the note, or not, as it is handed to the agent, by whether the session has such a set then,
  not when it was queued (see `docs/product/composer-queue.md`).
- The note is not content: a message that would be refused as blank is still refused.

**Typing directly into Codex's input box** also gives the model the reminder when the session has an unanswered
set and its answers are not being submitted. Codex's synchronous `UserPromptSubmit` hook supplies it as separate
developer context for that turn. The user's message appears unchanged in the conversation view and session history.
The hook skips the reminder if the message already ends with it, including the shorter form used by older
versions for the same set.

This applies only to submissions that run the hook in the main Codex session. The hook skips prompts beginning
with `/` and messages identified as coming from Octoboard or another session, including the card's answers.
If the hook is unavailable or cannot confirm the pending set in time, the prompt goes through without the extra
context. Direct input in other agents gets no reminder.

## One unanswered set per session

A session has at most one unanswered **question set**. Asking again while one is unanswered **replaces** it: the new
set has a new id, the result carries `replaced`, the id of the set withdrawn, and the card shows the new set. A set is
answered once.

The replacement opens expanded even if the user collapsed the previous card (see "Expanded and collapsed" below).
**Each window carries over compatible entries** from its own draft (see "What is entered" below).

- A field keeps its value if its `name` and kind match. A choice keeps only the selected options still available.
  New fields, fields of a different kind and fields that no longer accept the old value use their defaults.
- A choice keeps its note and written answer only if the choice itself is kept. Attachments stay with their
  written field.
- The card shows the question whose first field has the same name as the previous question's first field. If
  none matches, it shows the question at the previous position or the last question if the new set is shorter
  than that position.

Nothing is carried over when the replaced set's answers were being submitted as it was replaced.

What becomes of a set:

- **Answered**: it is gone once its answers are delivered, or may have been (see "Submitting" below); the session's hand
  goes down.
- **Replaced**, as above.
- **Withdrawn by its session** with `withdraw_questions` (see "Withdrawing: the `withdraw_questions` tool" above).
- **The session archived**, by any path, the archive at the end of a handoff included: the set is withdrawn unanswered.
  Deleting the session takes it with the record.
- **The session interrupted** (its process ended, an account switch, the daemon stopping): the set is kept. The session
  shows *interrupted*, not the hand, the card is not shown, and answers sent meanwhile are refused as the session not
  running. Once the session runs again the set and its card come back.
- **The daemon restarting** keeps every set; a delivery that was under way when it stopped is forgotten, so the set can be
  answered again.

The set is stored in `~/.octoboard/octoboard.db` (see `docs/product/files-octoboard-owns.md`).

## The session waits for the user

While a session has an unanswered set, it is shown **waiting for the user** over *working*, *done* or any other status
at its prompt, and over *dormant*: the raised hand, with all it brings — the system notification as the session starts
to wait, the rail's count, the Dock badge, the menu bar icon's list, the hand on its project row and workspace avatar (see
"The raised hand" in `docs/product/session-statuses.md`) — and it holds a quit up as any waiting session does (see
"Quitting" in `docs/product/application-lifecycle.md`). A session *starting*, *interrupted* or *archived* keeps that
status, and one already waiting for the user on its agent's own prompt keeps waiting for that.

**Only what is shown changes.** Beneath the hand the agent goes on as it was, and everything decided about the agent
reads its own status:

- a message from another session or from Octoboard is not held for the questions, and the answers themselves are
  written as soon as the agent can take a message (see "Messages held until a session can take them" in
  `docs/product/message-delivery.md`);
- an interrupt of its turn is not refused for them (see "When a key is sent" in `docs/product/interrupting-turns.md`);
- the message composer sends as it would without the questions (see `docs/product/message-composer.md`);
- the computer is kept awake by what the agent is doing beneath (see "When the computer is kept awake" in
  `docs/product/keeping-the-computer-awake.md`);
- a session whose first turn ends at its prompt with questions pending is not archived by its scheduled task (see
  "Archiving the sessions a run starts" in `docs/product/scheduled-tasks.md`).

On the wire a session record carries `pending_question_set: { id, status_beneath?, supersedes? }` while it has an
unanswered set: `status` is then `waiting_user`, and `status_beneath` is the status it would show without the set
(`working`, `idle` or `dormant`), absent where the status was left as it was. `supersedes` is the id of the set this one
replaced, absent for a set that replaced none and where the replaced set's answers were being submitted; a client
carries what the user entered from that set to this one by it. The session records the session tools give keep the
agent's own `status` and say `questions_pending: true` (see "Session records" in `docs/product/what-every-session-reads.md`); an owner
is not told that a session with questions pending is idle after its report (see "Notices to an owner" in
`docs/product/reporting-to-owners.md`).

## Where the card shows

The card is shown for the **selected session**, while it has an unanswered set and is neither interrupted nor archived,
whichever owner the right pane has. It is not a panel of the right pane (see `docs/product/right-pane-panels.md`): it
has no toggle in the top bar, takes no place in the pane's stacks and is never maximized or floated. While the archive
view or a page (Remote devices, Scheduled tasks) stands in the conversation view's place, neither the card nor its
banner shows. The card returns expanded or collapsed as the user left it.

**It floats at the top of the conversation view**, over the older output of its top rows, with an **8 px** inset at
the top and outer sides (**4 px** at 768 px and below). The side next to a docked panel uses the panel stack's
**10 px** gap between cards. The card shares the panel cards' look and lines up with their top edge (see "The panel
cards" in `docs/product/right-pane-panels.md`). The card leaves the conversation view at its usual size.

- **It comes first among the notices over the conversation view's top**: the banner of standing notices, the upload
  notice and the queue line stack below it, centred, and it does not make way for them (see
  `docs/product/standing-session-notices.md`, "The upload notice" in
  `docs/product/dropping-files-onto-a-terminal.md` and "The queue line" in `docs/product/composer-queue.md`).
- **Automatic height** fits the question shown, usually the first one when the card opens, and adjusts as the user
  pages through the set. The card grows to fit even when that covers the terminal's input and the message composer. Only
  when the question needs more than the maximum height below does its content scroll inside the card, while the header
  and footer stay in place.
- **While the message composer has focus**, the automatic height stops above it, with the same gap and room for notices
  as at the maximum height below, and the content scrolls if it needs more. The card grows back once focus moves to
  another part of the window; when a pointer press moves it, once the press ends. A menu the composer opens does not
  count as leaving it. A dragged height is unaffected. The terminal's input has no such exception: the card goes on
  covering it while it has focus.
- **The maximum height** is otherwise the same for automatic and dragged heights: it leaves a gap of **10 px** above
  the bottom of the conversation area, which includes the message composer, above 768 px, and **4 px** at 768 px and
  below. The notices below the card stay fully visible, with the same gap below the last of them.
- **Drag the bottom edge** up or down to set a height that holds across pages, up to the maximum. With the grip focused,
  Up and Down move it **16 px** at a time (**64 px** with Shift). Home and End take it to the minimum and maximum
  heights. The minimum keeps the header, a few lines of the page and the footer visible, even in a window too short to
  leave the gap or room for the notices, or to keep a focused composer uncovered.
- **Double-click the grip** to restore automatic height. A reopened card and a new question set also start at automatic
  height. Moving focus or typing in the terminal or composer leaves the chosen height in place.

**What covers the conversation view's area covers the card with it**: a maximized panel (see "Maximizing a panel" in
`docs/product/right-pane-panels.md`) and, at 768 px and below, the panel floating over the conversation view. A new set
arriving for the selected session while its card is expanded and on screen **restores a maximized panel once**, so that
the card is seen; maximizing the panel again afterwards covers the card. Selecting a session that already has an
unanswered set, or the card coming back from under the archive view or a page, restores nothing, and a set arriving
leaves a panel floating at 768 px and below where it is. A new report leaves a visible report and the card in place. A report that opens or maximizes
its panel covers the card (see "Pages that maximize the panel" in `docs/product/report-panel.md`).

A touch swipe neither shows nor hides the card (see `docs/product/touch-swipes.md`).

## Expanded and collapsed

The card's header has **Collapse questions**, an upward chevron, where a panel's header has Close panel. Collapsing
leaves the set waiting, and what was entered in it kept: the card is replaced by a **banner** in its place, first over
the conversation view's top, a one-line bar like the standing notices' banner, saying how many questions are
unanswered — counting the questions shown under the answers entered so far (see "Conditional display" in
`docs/product/question-fields.md`), and saying only "Questions" while the set is being read — and **Show questions**,
which expands the card again. On a narrow conversation view the sentence fades where it is clipped, with
its full text as its tooltip, before the button gives way. To assistive technology the sentence is the button's
description, not text of its own.

A quote written into the message composer can also collapse the card, when the card covers the composer (see "Clearing
what covers the conversation view's area" in `docs/product/right-pane-panels.md`).

**Each question set opens expanded by default**, including a set that replaces a collapsed one. If the user
collapses the new card, it stays collapsed until reopened, even when the session updates, the user switches
sessions or the window reloads. The window remembers the 200 sets collapsed most recently, per daemon, in the same
browser storage as the right pane's stacks (see "What is remembered" in `docs/product/right-pane-panels.md`). The sets
whose Questions panel the user had closed in an earlier version are taken over as collapsed, once, while no collapsed
set is stored yet.

The card announces itself with a panel card's frame (see "A panel coming forward" in
`docs/product/right-pane-panels.md`) as it comes expanded where no card was: a set arriving, Show questions, or a session
whose card is expanded being selected. Passing from one expanded set to another plays none.

Once the set is answered or withdrawn, the card or its banner goes, in every window.

## A question to a page

The card's header holds its title, **Questions**, then, while more than one question is shown, the position,
`n / total`, written left to right whatever the interface direction, then Collapse questions. A footer holds **Back** (from the
second shown question on) at the start and **Next** at the end, or **Submit** on the last shown question. The question
and the footer share a column of readable width, centred in a wide card.

Each page shows one question, top to bottom:

- **one heading**: a question's `title`, or, for a question in the short form, its choice's `label`;
- **the description**, one step quieter than the heading, in the muted text colour: the `description` of a
  question in either form, as Markdown with tables, headings, quotes and code blocks, its line breaks kept (see
  "Descriptions" in `docs/product/text-markdown.md`);
- **its images** (see "Images" below);
- **its fields**, in order (see `docs/product/question-fields.md`). A short form's choice draws neither its label nor its
  description again: the heading names its group of options and the description above describes it, also to
  assistive technology. A field's own label and description, in a question with a title, are drawn with the field, the
  description one step quieter than the label, in the muted text colour.

The question shown moves only by Back and Next, and the card remembers it with what was entered. **Enter in a field
neither moves to the next question nor submits**: in a `text` or `number` field it does nothing, in a date or time field
it does nothing more than settle a value left partly typed as empty (see "Date and time fields" in
`docs/product/question-fields.md`), and in a written field it starts a new line (see "The written field" below).

**Questions skipped by a condition** (see "Conditional display" in `docs/product/question-fields.md`) are passed over
by Back and Next and left out of `n / total`, which follows the answers as they change; the first question is always
shown. When an answer hides the question being shown, the card moves to the nearest shown question, the earlier one
when two are as near. Fields hidden by a condition, within a shown question, are not drawn.

While the set is being read the card shows its header and a loading state; a set that cannot be read shows a failure
card with Try again, and a set this version cannot read at all says so and asks the user to have the agent ask again.

### Selecting and quoting question text

Right-click the question or, with focus on its page, press the Menu key or `Shift+F10`. With no text selected, the
menu offers only **Select all**. With a selection, it offers **Copy**, **Quote** and **Select all**. Text inputs
keep their own editing menus and shortcuts. The selected text stays highlighted while the menu is open, as in the file
viewer (see "Selecting and copying" in `docs/product/file-viewer.md`).

- **Select all** or Cmd+A / Ctrl+A selects the current question only. Copying or quoting the whole question includes
  the visible options and descriptions and skips written answers, editor placeholders and hidden dropdown options.
- **Copy** puts the text selected when the menu opened on the clipboard.
- **Quote** appends that text as a Markdown block quote to the written field that last had focus on this page, or
  the first written field if the last one is gone or none has had focus. The field takes focus when the menu closes.
  Nothing is submitted or written to the session's input. The menu omits Quote when no written field is editable.

### Images

Only images embedded in the set are drawn, so nothing is fetched to show them.

**On desktop and web**, a question's images form a row of tiles that wraps onto more lines, never scrolling sideways.
Every tile is the same **160 px** wide, **4:3** box, the image contained in it, on a dark grey ground in both themes.
Under each, its caption is one line, faded where it is cut, with the full text as a tooltip while it is cut.
Pressing a tile opens the image in the image dialog, which steps through the question's images (see "The image
dialog" in `docs/product/report-page-components.md`).

**In the iOS app**, tapping a tile opens a preview. The top bar shows the current image's caption as its title
and Close at the leading end. Scroll the title horizontally to read a long caption. The title changes with the image.
For images over 100 million pixels the tile stays empty above the caption.

- With several images, arrows below the image flank the current image number and total. The previous arrow is
  disabled on the first image and the next arrow on the last. A single image has no arrows or count.
- At the initial zoom, swipe horizontally to change images. The arrows and swipe directions mirror
  in right-to-left layouts. Pinch or double-tap to zoom. While zoomed in, dragging pans the image and the arrows
  still change images. Each image opens fitted to the preview, even when revisited.

### The written field

A **written field** is a `textarea` field, labelled with its `label`, with its `placeholder` only where it gives one;
or a choice's note or written answer. One editor below a choice's options serves the choice's two written fields:

- **while a preset is chosen**, the optional **note**, labelled with the choice's `note_label`, sent as `<name>_note`;
- **while Other is chosen**, the required **written answer**, labelled "Your answer" (its accessible name adding the
  choice's label), sent as `<name>_answer`.

What is written, text and attachments, stays in the editor as the choice moves between a preset and Other, and is sent
as the field then shown; only that field is sent. Each has a default placeholder inviting a note or an answer, or files.

**The editor's height** follows its text. It starts as tall as the field's `rows` (4 lines when left out; 2 lines for a
choice's note and written answer), grows with its text up to 12 lines, and past them scrolls inside the field; it never
shrinks below its `rows`. A field whose `rows` is above 12 stays as tall as its `rows` and does not grow.

The editor is the message composer's own rich text input, the same one, not a copy: Markdown as it is typed, chips, the
`@` picker and the skill picker (a searchable bottom sheet on iOS, a list above or below the editor on desktop),
and **Attach files**,
with files picked, pasted or dropped attached as the composer attaches them (see "Attaching files" in
`docs/product/message-composer.md` and `docs/product/composer-mentions-and-skills.md`). Attach files shows its text or
only its icon by the composer toolbar's rule (see "The editor" in `docs/product/message-composer.md`). It has no send
key: Enter and Shift+Enter start a new line and no key sends or submits the answers, while Enter still picks from the
`@` picker or the skill picker when it offers choices, as in the composer. It has no queue button, no When to send and
no send button, and cannot be resized.

- **Text or an attachment alone is an answer**; a text of only blanks is not. Length limits count only the text.
- **Any number of images** go with a set's answers, as with one message. While a file is still being attached, Submit
  is unavailable, saying why.
- **Attachments are saved for the session** as a composer message's are, and are lost if the session's process ends
  before the answers are sent, and Submit is then refused.

**In the iOS app**, the page scrolls so that the line being written and the whole row of tools under it stay in view,
clear of Back, Next and Submit and of a docked keyboard: as the field takes focus, as its text changes, a quote
included, and as the keyboard, the orientation or the field's height changes. The same holds with a floating or a
hardware keyboard, where only the buttons could cover the tools. Where the line and the tools do not both fit, the line
comes first, and moves to the top if most of the tools show below it then. A page the user scrolled, or that Submit took
to a field to correct, stays there until they type or move to another written field.

On an iPhone on its side, Back, Next and Submit make way while a field is written over the keyboard, which leaves no
room for them, and come back once **Hide keyboard** lowers it. An iPad keeps them.

### What is entered

**What is entered is the window's own**, in every field: kept per set for as long as the set is pending, while the card
is collapsed and while the user is in other sessions, and in hidden fields and skipped questions too, but not across a
reload, and no other window sees it. It is dropped once the set is answered or withdrawn; once it is replaced, what
the new set takes of it is carried over (see "One unanswered set per session" above) and the rest dropped.

## Submitting

**Submit first checks every shown field of every shown question** (see "Checking the answers in the card" in
`docs/product/question-fields.md`). No error shows before the first press, except a `pattern` result shown on leaving its
field; a press with a field wrong moves to the first question holding one and puts focus on that field's control, and
from then on each field's error follows it as it changes. The daemon checks the answers again (see "Checking the
answers in the daemon" in `docs/product/question-fields.md`). An external app can submit a set for the user too (see
"Answering an action" in `docs/product/external-mcp-pending-actions.md`).

**While the answers are being sent**, every field of the card is shown disabled, uniformly translucent, the written
fields' attachments and Attach files included. Submit keeps its size and shows only a centred spinner in place of its
label. Back and Next are unavailable, and assistive technology is told the answers are being submitted. The fields
stay disabled once the daemon has taken the answers, until the session's record arrives without the set and the card
goes. Collapsing and expanding the card meanwhile shows it still disabled.

**A set takes one submission.** Of several windows submitting at once exactly one is delivered; the others are refused
as already being answered from another window (`question_set_already_submitted`), and a set answered, replaced or
withdrawn meanwhile is refused as no longer waiting (`unknown_question_set`).

**A failure** raises an error alert saying the answers could not be submitted, naming the session. A delivery that
certainly did not happen (the session not running, the daemon stopping, the agent refusing the message) leaves the set
pending, and the card editable again with what was entered. One whose acceptance is unconfirmed may already be in the
session, so the set is gone and nothing is sent again.

Once the answers are taken, screen readers are told they were submitted. Screen readers are also told when a set
arrives for the selected session, and when its set is replaced.

## The answers message

The answers are written into the session that asked, whichever session the user is looking at, as a user message: a
header naming the set, a blank line, then one `key: value` line per field answered, in the set's order, keyed by the
field's `name`: a choice's chosen value (Other as `__other__`), then its note or its written answer where one was given;
a multiple choice's or a `checkboxes` field's values joined by `, `; a `toggle` as `true` or `false`; a number as its
plain figure; any other value as its text. A field hidden, in a skipped question or left empty has no line (see "The
kinds" in `docs/product/question-fields.md`). A set with no field answered is the header alone.

```text
Questions card answers — question set 6b1e…

backup: nightly
backup_note: Keep a week of copies.
version: 2.4.0
channel: stable
format: __other__
format_answer: Plain CSV
```

A written field holding formatting, mentions or attachments is written as a composer message would write it, applied to
that field alone: a mention as the composer sends it, a file as its path on the daemon's host, and images handed to the
agent as images, in their places, where its agent takes images in a message. For how the daemon keeps the files
when the answers are submitted, see "Files of queued messages" in `docs/product/composer-queue.md`. Without such a
field the message is exactly the lines above.

The message is held by the same holds as Octoboard's other messages, and queued rather than refused while the agent
itself waits for the user (see "Messages held until a session can take them" in `docs/product/message-delivery.md`).
Answers with images still queued when the daemon makes a planned stop, or when their session is handed over, are
carried as text, each image as its path. The session's history view hides the message as one Octoboard wrote (see
`docs/product/session-history.md`).

## Keyboard focus

The card, or the banner in its place, is the region **Questions** of the `F6` cycle, after the archive view and before
the banner of standing notices, while it is on screen and nothing covers the conversation view's area (see "Moving focus
between regions with F6" in `docs/product/moving-focus-between-regions.md`). `F6` lands on the card itself, never on an
option or a button; the card's focus ring is drawn around the whole card.

- **A set arriving takes no focus**, in a new card or a replacing one: the user may be typing, and keys already under
  way must not choose an answer.
- **Expanding the card on purpose**, with Show questions from the keyboard or the pointer, moves focus into the card,
  where `F6` would land — by a tap, where no on-screen keyboard is raised (see "Focus after a tap" in
  `docs/product/moving-focus-between-regions.md`). Focus the user moves elsewhere meanwhile stays there.
- **The card or the banner going while it holds focus** — the card collapsed, either answered or withdrawn — hands
  focus to the conversation view.
