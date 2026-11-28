# Markdown in short texts

The short texts a session writes into a question or a report — a label, an option's description, a table's cell — take a
small part of Markdown, so that marks such as `**` are drawn rather than shown. No mark changes the size of the
text or the height of its line. The desktop, the browser and the iOS app follow the same rules. The texts that are
full Markdown (a report's `markdown` block, a `callout`'s text) are not these; see
`docs/product/markdown-documents.md`. The `description` of a question or a field is in between: see "Descriptions" below.

## What is drawn

- **Everywhere**: bold (`**` or `__`), italic (`*` or `_`), strikethrough (`~~`), inline code, and links as
  `[text](address)` or `<address>`.
- **In a text of several lines**, also: a line break where one is written; a small gap, less than a line, where blank lines are
  written, the same however many they are; and bulleted and ordered lists, nested ones too, with a gap around them or
  between their items only where a blank line is written there. On the desktop and in the browser the lines of an option's
  description stand closer than the text around them, so that it reads as one block. A line that wraps in a list starts under the item's
  text. An ordered list is numbered on from its first number, always as `1.`. A task list is an ordinary list whose boxes
  stay as the text `[ ]` and `[x]`.

Everything else is shown as written: headings, tables, images, quotes, code blocks, rules, formulas, HTML, entities,
backslash escapes and addresses standing alone. Nothing written can add an element or a script to the page.

**A link** opens in the system browser when pressed, under the same rule as elsewhere in a report: only an absolute web
or mail address. In the iOS app an address on the device's own loopback opens inside the app instead (see
`docs/product/web-pages-on-a-device-in-the-ios-app.md`). Any other address leaves the link's text alone. In an option, a
label, a tab's name, a caption, a column's header and a button, every link is only its text.

## Where

| Text | Marks | Lines and lists | Links open |
|---|---|---|---|
| Question: `title`, or the `label` of the short form | yes | no | yes |
| Question: `description`, in either form | see "Descriptions" | | yes |
| Field: `label`, `note_label` | yes | no | no |
| Field: `description` | see "Descriptions" | | yes |
| Option: `label` | yes | no | no |
| Option: `description` | yes | yes | no |
| A switch's `label` | yes (iOS: taken off) | no | no |
| Placeholder, an image's `description` | taken off | no | no |
| Report: page `title`, section `heading`, callout `title` | yes | no | yes |
| `key_values`: `key` | yes | no | yes |
| `key_values`: `value` | yes | yes | yes |
| `stat`: `label`, `value`, `change` | yes | no | yes |
| `table`: cells | yes | no | yes |
| `table`: column `label` | yes | no | no |
| `tabs` and `divider`: `label`; `code`, `diff` and `copyable`: `label` | yes | no | no |
| `submit` and `choices` of a stored page: labels | yes | no | no |
| `table`: `caption` | yes (iOS: taken off) | no | no |
| Every text of a `chart` | taken off | no | no |
| `code`, `diff` and `copyable`: the content | as written | as written | no |

The iOS app takes the marks off a select's options too, as the system draws its menu.

Where lines and lists are not read, a line break is a space, except in a text area's placeholder and a chart, which keep
theirs. Inline code is monospaced: on the desktop at 0.9 of the size around it, on a light fill; on iOS with no fill.

Accessible names, tooltips and the names of copy buttons have the text without its marks. A table is sorted and filtered
by the text without them. The value an option or a field sends, and what a copy button copies, are exactly as given.

## Descriptions

The `description` of a question, in the general form and the short one alike, and of a field is Markdown drawn as a
report's `markdown` block is, under the same rules for what it may load and open (see "Content" in
`docs/product/report-page-components.md`): tables, headings, quotes, code blocks, rules, task lists, formulas, embedded
images and addresses standing alone are drawn, HTML is shown as text. It differs from a `markdown` block in this:

- **It looks as an option's description does**: the size of its place, the muted text colour throughout but for its
  links, its lines as close, a line break where one is written and a gap of 8 px where blank lines are, but none between
  a text and a list written right under it. A table, a heading, a quote, a code block and a rule always have the gap around them. A heading is bold at the size of the
  text, so never larger than the title or label it stands under, nor in its colour.
- **A table is as wide as the card, or scrolls sideways inside it** where its columns need more room, the card and the
  text around it staying in place. While it scrolls it is a region the keyboard reaches; its arrow keys do not change the
  choice of a group of radio buttons it describes.
- **Ordinary text stays as it is**: what the next section says of lists, asterisks, underscores, tildes, prices and marks beside
  Chinese holds here too. So do these: `>5` and `>=3` are no quotes; a line of one or two dashes under a text makes it no
  heading; a backslash in a Windows path (`C:\_work`) stays; a definition nothing refers to, or with no address to open
  (`[note]: back up first`), is shown; an address standing alone ends where text that
  follows with no space (Chinese, Japanese, Thai, a Korean particle) or punctuation such as `。`, `،` or `»` begins, less
  the punctuation and the unopened closing brackets before that, so that `(https://example.com/a)。` links to
  `https://example.com/a`, while accented letters stay in it; and two dollars with no partner (`a $$ b`, or a line that
  starts with them) start no formula.

The iOS app shows a formula's source instead of drawing it, leaves footnotes as written, sets an embedded image on a line
of its own, and lets the table's place be the width of the text above the card, where the description stands. Its Select all
and Quote take a description's text without its marks, with a tab between a table's cells. It draws
quotes and lists 16 levels deep, and shows the marks of a deeper one as text.

What it does take for Markdown, where a short text shows it as written: three dashes or equals signs under a line make
that line a heading, a line indented by four spaces after a blank line is code, `\*` is an asterisk and `&amp;` an
ampersand.

## What is not taken for Markdown

A text is often written with no thought of Markdown, so doubt leaves it as it is:

- `snake_case`, `__init__`, `a * b`, `2*3*4`, `a**b`, `~/path`, `*args`, and any mark without its partner;
- globs: `*.ts`, `*.*`, `test-*.ts`, `src/*`, `**/*.ts`, `src/**`. A path or a command in bold (`**/clear**`) is bold: the
  next asterisks after its slash are the two that close it;
- asterisks alone between quotation marks (`“*”`, `"**"`), and one after Chinese and before a number, as a note's mark or
  a product is written: `价格*1、送料*2`, `宽*2`;
- a list of one item, unless it is a `-` whose text does not start with a digit, or a `1.`: `2026. 年`, `- 5 度` and
  `* required` are text. So are items with nothing in them (`-`, `1.`) and numbers above 999;
- an ordered list whose numbers neither count up by one nor are all `1.`: `24. Dezember` above `31. Dezember` are
  dates, which a list would renumber. `1.` on every item is a list, numbered from 1;
- a heading written with a line of `-` or `=` under it, whose text keeps its marks (not in a description);
- an ordered list right under a line of text, with no blank line, unless it starts at 1.

Marks may touch Chinese, Japanese and other text written without spaces, and its punctuation: `**注意：**文字` is bold up
to the colon. Standard Markdown leaves the asterisks there, because a closing mark after punctuation has to be followed by
a space or more punctuation. This holds for two or more asterisks and for `~~`. A single asterisk keeps to standard
Markdown, so that `姓名*（必填）、电话*（必填）` shows both of its asterisks, while `长*宽*高` is still italic in the middle.
