# Questions panel

A session asks the user for everything it needs from them — decisions to make and values to fill in — with its
`ask_questions` tool, and the user answers in the **Questions panel**, a panel of the right pane that is only ever shown
maximized, over the selected session's conversation view. The panel shows the set one question to a page; the answers
go back into the session as one message. While the questions wait for an answer the session shows *waiting for the
user*, the raised hand, without the session itself being held.

A report page takes no input: the Report panel only shows reports, and a page stored with a form before shows it read-only
(see "Pages stored with a form" in `docs/product/report-page-components.md`).

## Asking: the `ask_questions` tool

Every session is offered `ask_questions`: a console session, a project coordinator, independent or with a parent, and a
worker (see "The console session's tools" and "Project coordinators' tools" in `docs/product/hub-orchestration.md`). It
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
Questions panel, to wait for the answers as a message, and to put every open question into one call. A session
that reports to a parent is told, where a round of work ends with its questions unanswered, to say so in its report and
list it as an open item, so that the report does not archive it and withdraw them; its parent does not answer them.

## One unanswered set per session

A session has at most one unanswered **question set**. Asking again while one is unanswered **replaces** it: the
result carries `replaced`, the id of the set withdrawn, the panel shows the new set, and what the user had entered in
the old one is lost. A set is answered once.

What becomes of a set:

- **Answered**: it is gone once its answers are delivered, or may have been (see "Submitting" below); the session's hand
  goes down.
- **Replaced**, as above.
- **The session archived**, by any path, the archive at the end of a handoff included: the set is withdrawn unanswered.
  Deleting the session takes it with the record.
- **The session interrupted** (its process ended, an account switch, the daemon stopping): the set is kept. The session
  shows *interrupted*, not the hand, the panel is not offered, and answers sent meanwhile are refused as the session not
  running. Once the session runs again the set and its panel come back.
- **The daemon restarting** keeps every set; a delivery that was under way when it stopped is forgotten, so the set can be
  answered again.

The set is stored in `~/.octoboard/octoboard.db` (see `docs/product/files-octoboard-owns.md`).

## The session waits for the user

While a session has an unanswered set, it is shown **waiting for the user** over *working*, *done* or any other status
at its prompt, and over *dormant*: the raised hand, with all it brings — the system notification as the session starts
to wait, the rail's count, the Dock badge, the menu bar icon's list, the hand on its project row and console avatar (see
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

On the wire a session record carries `pending_question_set: { id, status_beneath? }` while it has an unanswered set:
`status` is then `waiting_user`, and `status_beneath` is the status it would show without the set (`working`, `idle` or
`dormant`), absent where the status was left as it was. The session records the session tools give keep the agent's own
`status` and say `questions_pending: true` (see "Session records" in `docs/product/what-every-session-reads.md`); an owner
is not told that a session with questions pending is idle after its report (see "Notices to an owner" in
`docs/product/reporting-to-owners.md`).

## Where the panel shows

The Questions panel is a kind of the right pane's stack (see `docs/product/right-pane-panels.md`), first in its order, a
session's kind as a project session's Report panel is. It is **offered**, with its toggle, while all of these hold:

- the selected session has an unanswered set and is neither interrupted nor archived;
- the right pane's owner is that session's own: the console session that owns the pane, or the project of the selected
  project session (see "What the right pane shows" in `docs/product/window-layout.md`).

While the pane shows another project's panels, is the current console's (its Terminal panel alone), or has no owner, there is no Questions panel and no toggle: the
session's raised hand in the sidebar is what shows. On the Remote devices and Scheduled tasks pages the panel is not
shown, as no right pane is.

**The panel is always maximized, at every width.** Its card covers the conversation view's area, or the archive view in
its place, as a maximized panel's card does (see "Maximizing a panel" in `docs/product/right-pane-panels.md`): **8 px**
in from the area's edges (**4 px** at 768 px and below), **10 px** from a docked column of other panels beside it, the
area unusable beneath it. Its header has Close panel and no Maximize panel or Restore panel size. The card
takes the sidebar's background, as every panel card does (see "The panel cards" in `docs/product/right-pane-panels.md`).

- **The other open panels stay docked** beside it; with none, the card reaches the window's end.
- **One maximized panel**: opening the Questions panel, by itself or by its toggle, restores a Report or Terminal panel
  that was maximized, for good: closing the Questions panel maximizes nothing again. Maximize panel on another panel while
  the Questions panel is open closes the Questions panel for its set.
- **While the right pane's group floats**, the Questions panel stays where it is, over the conversation view, and the
  revealed floating group is drawn above it. The dock-or-float toggle moves the other panels only; it never opens,
  closes or moves this one.

**At 768 px and below it is the same card**, not a floating panel (see "At 768 px and below: one panel floats over the
conversation view" in `docs/product/right-pane-panels.md`). A panel floating there opens above it and closing that
panel leaves it as it was; a set that arrives while a panel floats leaves that panel open above it. Opening the
Questions panel with its toggle closes the panel floating, so that the Questions panel is seen. A touch swipe never opens
or closes it (see `docs/product/touch-swipes.md`).

**An archive view opened, or a Quote** (see "Clearing what covers the conversation view's area" in
`docs/product/right-pane-panels.md`), closes an open Questions panel for its set, as Close panel does; its toggle opens it
again, over the archive view too.

## Open and closed, and the toggle

**Whether the panel is open is kept per question set**, not per session: a set the user has not closed has its panel
open. So a new or replacing set opens the panel by itself, a session selected later shows its set's panel open unless
the user closed that set, and a set closed stays closed across switching sessions and reloading. The window remembers
the 200 sets closed most recently, in the same browser storage as the right pane's stacks (see "What is remembered" in
`docs/product/right-pane-panels.md`).

**The toggle** in the top bar shows a speech bubble with a question mark. Above 768 px it sits just before the right
pane's dock-or-float toggle, since that toggle does not move this panel; where that toggle is not drawn it is the first
of the panel toggles. The panel counts as on screen whenever it is open, a floating panel over it included.

| The panel | Label and tooltip | Badge |
|---|---|---|
| Not on screen | Show questions panel (waiting for your answer) | a dot in the warning colour at the toggle's top end corner |
| On screen | Hide questions panel | none |

The dot does not move. Pressing the toggle opens
or closes the panel for its set: above 768 px it does nothing else, no floating group being revealed or sent away; at
768 px and below, opening it also closes the panel floating there.

Once the set is answered or withdrawn, the panel and its toggle go, in every window.

## A question to a page

The panel's header holds its title, **Questions**, then, while more than one question is shown, the position,
`n / total`, written left to right whatever the interface direction, then Close panel. A footer holds **Back** (from the
second shown question on) at the start and **Next** at the end, or **Submit** on the last shown question. The question
and the footer share a column of readable width, centred in a wide card.

Each page shows one question, top to bottom:

- **one heading**: a question's `title`, or, for a question in the short form, its choice's `label`;
- **the description**, one step quieter than the heading, in the muted text colour: a question's Markdown `description`,
  or the short form's `description`;
- **its images** (see "Images" below);
- **its fields**, in order (see `docs/product/question-fields.md`). A short form's choice draws neither its label nor its
  description again: the heading names its group of options and the description above describes it, also to
  assistive technology. A field's own label and description, in a question with a title, are drawn with the field, the
  description in the normal text colour.

The question shown moves only by Back and Next, and the panel remembers it with what was entered. **Enter in a field
neither moves to the next question nor submits**: in a `text` or `number` field it does nothing, in a date or time field
it does nothing more than settle a value left partly typed as empty (see "Date and time fields" in
`docs/product/question-fields.md`), and in a written field it starts a new line (see "The written field" below).

**Questions skipped by a condition** (see "Conditional display" in `docs/product/question-fields.md`) are passed over
by Back and Next and left out of `n / total`, which follows the answers as they change; the first question is always
shown. When an answer hides the question being shown, the panel moves to the nearest shown question, the earlier one
when two are as near. Fields hidden by a condition, within a shown question, are not drawn.

While the set is being read the panel shows its header and a loading state; a set that cannot be read shows a failure
card with Try again, and a set this version cannot read at all says so and asks the user to have the agent ask again.

### Images

A question's images form a row of tiles that wraps onto more lines, never scrolling sideways. Every tile is the same
**160 px** wide, **4:3** box, the image contained in it, on a dark grey ground in both themes. Under each, its caption is
one line, faded where it is cut, with the full text as a tooltip while it is cut. Pressing a tile opens the image in the
image dialog, with the file viewer's zoom and pan. Only images embedded in the set are drawn, so nothing is fetched to
show them.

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
`@` picker and the skill picker (their list above the editor where there is room, else below), and **Attach files**,
with files picked, pasted or dropped attached as the composer attaches them (see "Attaching files" in
`docs/product/message-composer.md` and `docs/product/composer-mentions-and-skills.md`). It has no send key: Enter and
Shift+Enter start a new line and no key sends or submits the answers, while Enter still picks from the `@` picker or the
skill picker when it offers choices, as in the composer. It has no queue button, no When to send and no send button,
and cannot be resized.

- **Text or an attachment alone is an answer**; a text of only blanks is not. Length limits count only the text.
- **At most 10 images** go with all of a set's answers together, as with one message. While more are attached, or while
  a file is still being attached, Submit is unavailable, saying why.
- **Attachments are saved for the session** as a composer message's are, and are lost if the session's process ends
  before the answers are sent, and Submit is then refused.

**What is entered is the window's own**, in every field: kept per set for as long as the set is pending, while the panel
is closed and while the user is in other sessions, and in hidden fields and skipped questions too, but not across a
reload, and no other window sees it. It is dropped once the set is answered, replaced or withdrawn.

## Submitting

**Submit first checks every shown field of every shown question** (see "Checking the answers in the panel" in
`docs/product/question-fields.md`). No error shows before the first press, except a `pattern` result shown on leaving its
field; a press with a field wrong moves to the first question holding one and puts focus on that field's control, and
from then on each field's error follows it as it changes. The daemon checks the answers again (see "Checking the
answers in the daemon" in `docs/product/question-fields.md`).

**While the answers are being sent**, every field of the panel is shown disabled, uniformly translucent, the written
fields' attachments and Attach files included; Submit shows that it is under way, Back and Next are unavailable, and
assistive technology is told the answers are being submitted. The fields stay disabled once the daemon has taken the
answers, until the session's record arrives without the set and the panel goes. Closing and opening the panel meanwhile
shows it still disabled.

**A set takes one submission.** Of several windows submitting at once exactly one is delivered; the others are refused
as already being answered from another window (`question_set_already_submitted`), and a set answered, replaced or
withdrawn meanwhile is refused as no longer waiting (`unknown_question_set`).

**A failure** raises an error alert saying the answers could not be submitted, naming the session. A delivery that
certainly did not happen (the session not running, the daemon stopping, the agent refusing the message) leaves the set
pending, and the panel editable again with what was entered. One whose acceptance is unconfirmed may already be in the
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
Questions panel answers — question set 6b1e…

backup: nightly
backup_note: Keep a week of copies.
version: 2.4.0
channel: stable
format: __other__
format_answer: Plain CSV
```

A written field holding formatting, mentions or attachments is written as a composer message would write it, applied to
that field alone: a mention as the composer sends it, a file as its path on the daemon's host, and images handed to the
agent as images, in their places, where its agent takes images in a message. Its files are moved into the session's
composer directory when the answers are taken, and moved back where the delivery certainly failed (see "Files of queued
messages" in `docs/product/composer-queue.md`). Without such a field the message is exactly the lines above.

The message is held by the same holds as Octoboard's other messages, and queued rather than refused while the agent
itself waits for the user (see "Messages held until a session can take them" in `docs/product/message-delivery.md`).
Answers with images still queued when the daemon makes a planned stop, or when their session is handed over, are
carried as text, each image as its path. The session's history view hides the message as one Octoboard wrote (see
`docs/product/session-history.md`).

## Keyboard focus

The panel is the region **Questions**, the first of the panels' stops in the `F6` cycle while it is open (see "Moving
focus between regions with F6" in `docs/product/moving-focus-between-regions.md`); the conversation view it covers is not a
stop. `F6` lands on the panel itself, never on an option or a button.

- **The panel appearing**, by itself or by its toggle, takes keyboard focus only from the conversation view's area it
  covers, putting it on the panel itself: a set can arrive while the user is typing, and keys already under way must not
  choose an answer. Focus anywhere else stays, except that at 768 px and below, where opening it with its toggle closes
  the panel floating there, focus held in that panel moves to the Questions panel itself — opened by a tap, with no
  on-screen keyboard raised (see "Focus after a tap" in `docs/product/moving-focus-between-regions.md`).
- **Focus meant for the conversation view** goes to the panel while it covers it.
- **The panel going while it holds focus**, closed or answered, hands focus to the conversation view.
