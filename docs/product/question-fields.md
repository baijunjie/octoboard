# Question fields

A question a session asks in the Questions card holds one or more **fields**, which the user fills in together on the
question's page (see "Asking: the `ask_questions` tool" in `docs/product/questions-card.md`). This doc is the catalogue
of the fields: each kind, its properties, how it is drawn and answered, the conditions that show or hide a field or a
whole question, and the checks a field passes when the set is asked and when it is answered. A report page drawn from a
form stored before pages became read-only shows the same kinds as values to read (see "Pages stored with a form" in
`docs/product/report-page-components.md`).

## Every field

A field is an object whose `type` names its kind, with that kind's properties beside it. Every field has:

- `name`, the key its answer comes back under: unique over the **whole set**, every question's fields together, and not
  the name of a choice's note or written answer (`<name>_note`, `<name>_answer`);
- `label`, what the field asks;
- optionally `description`, help text in the normal text colour (for a group of options, between its label and its
  options);
- optionally `visible_when` (see "Conditional display" below).

Its description is Markdown, tables included, and its label and its options' texts take a small part of Markdown (see
`docs/product/text-markdown.md`); its `name` and every value are used as given.

Every kind but `toggle` and `slider` also takes `required`; a choice is always required. A required field carries no
visible mark: it is announced as required to assistive technology. A placeholder is shown only where the field gives
one, except the drop-down's, which has a default of its own, and a choice's note and written answer, which have the
card's own (see "The written field" in `docs/product/questions-card.md`).

## The kinds

| Kind | Properties | Drawn as | Answered as |
|---|---|---|---|
| `choice` | see "The choice field" below | a group of radio buttons, or of checkboxes for a multiple choice, with the card's Other last | the chosen value, or the values chosen; with `<name>_note` or `<name>_answer` |
| `text` | `default`, `placeholder`, `pattern`, `min_length`, `max_length` | a plain single-line field | a string |
| `textarea` | as `text` without `pattern`, plus `rows` (1 to 40, 4 when left out), the editor's starting height in lines | the rich text input, with attachments (see "The written field" in `docs/product/questions-card.md`) | a string, written as a composer message would write it |
| `number` | `default`, `min`, `max`, `step` | a single-line field; a comma stands in for the decimal point when the value has no point | a number |
| `date`, `time`, `datetime` | `default`, `min`, `max`, as `YYYY-MM-DD`, `HH:MM` and `YYYY-MM-DDTHH:MM` (local) | the application's own date and time fields (see "Date and time fields" below) | a string in that form |
| `radio` | `options` (`[{ value, label? }]`, values unique; the label is the value when left out), `default` | a group of radio buttons | the chosen value |
| `select` | as `radio`, plus `placeholder` (a localized "choose an option" when left out) | a drop-down | the chosen value |
| `checkboxes` | `options`, `default` (a list of values), `min_selected`, `max_selected`; `required` means at least one | a group of checkboxes | the values chosen, in the options' order |
| `toggle` | `default` (false when left out) | a switch | `true` or `false` |
| `slider` | `min` and `max` (both required, `min` below `max`), `step`, `default` (`min` when left out) | a slider | a number |

In `radio` and `checkboxes`, each option can also carry a `description`, shown below its own label, and a boolean
`recommended`, which adds a localized Recommended badge. Any number of options may be recommended. The badge follows the
last word of the label; where the label's last line has no room for it, the whole badge starts the next line.

**Initial selections in the Questions card.** An explicit `default` takes precedence, including an empty list for
`checkboxes`. Otherwise a `radio` starts with the first recommended option selected, and `checkboxes` starts with the
recommended options checked in option order, up to `max_selected` if given. With no recommendations or default, the
field starts empty. For a `choice`, see "The choice field" below.

Initial selections count for conditional display and submission just like a selection the user makes. The card keeps
changes, including a cleared selection, when the user returns to the question. On a stored report page a
recommendation adds only the badge (see "Pages stored with a form" in `docs/product/report-page-components.md`).

**A `select`'s clear button.** While a `select` holds a value, a clear button (×, named Clear) stands inside its end,
before the arrow; while it holds none the button is not shown. Pressing it, or Backspace or Delete on the focused
drop-down, empties the field: its placeholder shows again, focus is on the drop-down, and the field is answered as no
option chosen, a `select` given a `default` included. A required one emptied so is wrong as any empty required field
is, and as with every field its error shows only once Submit has been pressed (see "Checking the answers in the card"
below). The button is unavailable while the answers are being sent. A `select` on a stored report page has none (see "Pages stored with a
form" in `docs/product/report-page-components.md`).

A `textarea`'s length limits count only its text, not what is attached to it. A `text` stays a plain one-line input, so
its `pattern` keeps its meaning.

**What the answers leave out**: a field hidden or in a skipped question, and an optional field left empty — a text of
only blanks, a number not given, no option chosen, no box ticked. A `toggle` and a `slider` always hold a value, so
a shown one is always answered. How the answers are written into the session is in "The answers message" in
`docs/product/questions-card.md`.

## The choice field

A `choice` is a decision with presets, the card's own **Other** and a note:

| Property | What it is |
|---|---|
| `name` | The key the choice comes back under. Its note comes back as `<name>_note` and its written answer as `<name>_answer`. |
| `label` | What the user is asked to decide. |
| `description` | Optional; shown under the label. |
| `options` | At least two presets, each `{ value, label, description, recommended? }`, with distinct nonblank values and a nonblank label and description. Exactly one is `recommended: true`. `__other__` is reserved. |
| `multiple` | Optional; `true` lets several presets be chosen. |
| `note_label` | Required; the label of the optional note the user may write after choosing a preset. |

The options show each with its description, the Recommended badge on the recommended one, and **Other** last, an
exclusive option the card adds to every choice, value `__other__`, which requires a written answer. The recommended
preset starts selected even for a multiple choice, so its optional note is visible from the start. Choosing Other
clears every preset and shows the required written answer. Choosing a preset clears Other and shows the optional note
(see "The written field" in `docs/product/questions-card.md`).

A question that is a single choice can be given in a short form (see "Asking: the `ask_questions` tool" in
`docs/product/questions-card.md`); its choice is then drawn under the question's heading (see "A question to a page"
in `docs/product/questions-card.md`).

## Conditional display

A field, or a whole question, takes `visible_when: { "field": <name>, "equals": <string | number | boolean> }`. It is
shown only while the field named `field` is shown and holds `equals`: for a `checkboxes` field or a multiple choice,
while its selection contains it; for a `toggle`, the boolean; for a choice or another field with options, the value of
one of its options (`__other__` for a choice's Other). A `textarea` holds the text it would send, its mentions and
files written out as in the answers message.

- **What a condition may name**: a question's condition names a field of an earlier question; a field's names a field
  of an earlier question or another field of its own question.
- A hidden field holds no value for what depends on it, so a field or a question whose condition names a hidden field
  is hidden too.
- **A hidden field and a skipped question are neither checked nor answered.** What was entered in them is kept for as
  long as the set is pending, so it is there again if an answer changes back, but it is never sent while hidden.

How a skipped question leaves the pager is in "A question to a page" in `docs/product/questions-card.md`.

## Checking a set when it is asked

`ask_questions` checks each field against its kind's schema and the rules the schema cannot state, and refuses the whole
call at the first failure (see "Asking: the `ask_questions` tool" in `docs/product/questions-card.md`):

- the types, the required properties, no property the kind does not list, no blank string where one is required, and
  the bounds: a `pattern` up to **512** characters, a text area's `rows` up to **40**, and every length or selection
  count a 32-bit unsigned integer;
- names unique over the set, the notes and written answers of every choice included;
- the options of a field have distinct values, a default is the value of an option (for `checkboxes`, each once, as
  many as `min_selected` and `max_selected` allow), and `min_selected` is at most the number of options and not above
  `max_selected`;
- `min_length` is not above `max_length`, a number's `min` not above its `max` (a slider's below it), a date's or time's
  `min` not after its `max`, and each default is within its field's bounds;
- every date, time and date-and-time is well formed and exists;
- a text field's `pattern` compiles as the card tests it (see "Checking the answers in the card" below), and the
  field's `default` matches it;
- a choice's own rules, as in "The choice field" above;
- a condition names a field it may name (see "Conditional display" above) and a value that field can hold.

## Checking the answers in the card

Submit first checks every shown field of every shown question (see "Submitting" in
`docs/product/questions-card.md`): while any is wrong nothing is sent, each wrong field says under it what is wrong,
and from then on the fields are checked again as the user edits them. A value that breaks a `required`, `pattern`,
length, bound or selection limit therefore never reaches the session.

What a field can be told, by kind:

- an empty required field: to enter a value; for a `radio`, a `select` or a single choice, to choose an option; for
  `checkboxes` or a multiple choice, to choose at least one (a choice's written answer, required while Other is chosen,
  is a field to enter a value in);
- `text` and `textarea`: that the value does not match the format the field asks for, that it could not be checked
  against that format (below), or the least or most number of characters;
- `number`: that the value is not a number, the least or most it may be, or the step its values go in, counted from
  `min` (or from 0);
- `date`, `time` and `datetime`: the earliest or latest it may be;
- `checkboxes`: the least or most number of options to choose.

The messages follow the UI's language, and the limits in them are formatted for it. An empty optional field is never
wrong, and a text of only blanks counts as empty. A written field holding only attachments is not empty.

**A text field's `pattern`** is a JavaScript regular expression the whole value must match: it is tested as
`^(?:pattern)$` with the `v` flag, else the `u` flag, else none, whichever compiles first. It is tested when the user
leaves the field and when Submit is pressed, never on each keystroke, and its result is shown on leaving the field even
before any press. Since the pattern is the session's, it is never run on the window's own thread: each test runs in the
background, one at a time, with **100 ms** to finish. A test that does not finish in time counts as not matching, and
the field says its value could not be checked against the expected format. While a press waits for its tests, the
card's fields are disabled as they are while the answers are being sent.

## Checking the answers in the daemon

`submit_question_set` checks the answers again, whatever window or external app sent them, and refuses them with `unreadable_request`,
leaving the set pending, unless:

- every key names a field of the set, with a string, a number, a boolean or a list of strings as its kind takes;
- every shown field holds a value it takes: present when required, within its lengths (a written field counting its
  text alone), its number bounds and step, its dates' and times' form and bounds, its options and its selection counts;
- every shown choice holds one of its options, or several for a multiple choice, its Other with a nonblank written
  answer, and only the note or written answer that goes with what was chosen;
- no value is given for a hidden field or a field of a skipped question, worked out from the answers themselves.

The daemon does not test a text field's `pattern`: the session's expression is run only in the card, with its time
limit.

## Date and time fields

The application draws its own date and time fields; the system's or browser's own pickers never appear, in the
Questions card or anywhere else in the window (the Scheduled tasks form uses the same fields, see "The form" in
`docs/product/scheduled-tasks-page.md`).

- **The field is a row of segments** — day, month and year, hour and minute — typed into or stepped with the arrow
  keys, in the order, with the separators and the 12- or 24-hour clock of the UI's language rather than the browser's.
- **A `date` or `datetime` field has a calendar button** at its end, opening a calendar to pick the day from; picking
  one keeps the time already entered and closes the calendar. A `time` field has none.
- **Its value is the text the wire carries** (`YYYY-MM-DD`, `HH:MM`, `YYYY-MM-DDTHH:MM`), and empty while the field is
  empty. A field only partly filled holds the empty value once focus leaves it or Enter is pressed in it, so a required
  one is then reported as empty.
- **`min` and `max` grey out the calendar's days outside them** and stop its month navigation at them; a `datetime`'s
  day is greyed only when the whole of it is out of range. Typing in the segments is not limited by them: a value typed
  out of range is held, and refused when the answers are checked (see "Checking the answers in the card" above).

**Known limit**: in a column narrower than about 228 px, a long localized date and time does not fit inside its field,
which then scrolls.
