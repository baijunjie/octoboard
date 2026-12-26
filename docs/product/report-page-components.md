# Report page components

A **report page** is what a session pushes to its report panel (see `docs/product/report-panel.md`): a tree of
**components** drawn from the fixed catalogue below — Markdown, tables, charts and the rest — which Octoboard draws
with its own interface components. This doc is the catalogue: the page object, each kind of component and how it is
drawn, the checks a page passes when it is pushed, the guide a session reads them in, and how a page stored with a form
before pages became read-only is drawn. How a page is pushed and paged through is in `docs/product/report-panel.md`;
what a page cannot do, network included, is in "What a page may contain, and what it cannot do" there.

## The page object

A page is a JSON object with an optional `title` and a `body`, the components shown top to bottom; `show_page` takes
those two properties as its arguments. A `title` must be nonblank and
appears above the body. The `body` holds at least one component. Every component has a `type` naming its kind, with that kind's
properties beside it.

```json
{
  "title": "Release check",
  "body": [
    { "type": "markdown", "text": "Two checks failed on **main**." },
    { "type": "table", "columns": [{ "label": "Check" }, { "label": "Result" }],
      "rows": [["lint", "failed"], ["unit tests", "failed"]] }
  ]
}
```

The kinds, by what they do:

- **layout**: `section`, `columns`, `tabs`, `divider` (see "Layout" below);
- **content**: `markdown`, `callout`, `key_values`, `stat`, `code`, `diff`, `copyable` (see "Content" below), `table`
  (see "Tables" below) and `chart` (see "Charts" below).

**A page takes no input.** The input fields (`text`, `textarea`, `number`, `date`, `time`, `datetime`, `radio`,
`select`, `checkboxes`, `toggle` and `slider`) and the submitters (`submit` and `choices`) are refused in a page pushed
now (see "Checking a page when it is pushed" below): the session asks the user with `ask_questions` instead, whose
questions hold the same fields (see `docs/product/question-fields.md`). A page stored with them before still shows them,
read-only (see "Pages stored with a form" below).

## The page guide

A session reads the catalogue with its `page_guide` tool, offered to the same sessions as `show_page` (see "The
console session's tools" and "Project coordinators' tools" in `docs/product/hub-orchestration.md`). It takes a `topic`:

| Topic | Covers |
|---|---|
| `pages` | the page object, `section`, `markdown`, that a page is read-only and takes no `visible_when`, local image attachments, pushing revisions as new pages, reading and withdrawing pages |
| `forms` | that a page takes no input field or submitter, and that the user is asked with `ask_questions` instead: a decision as a choice question of its own, related values in one question, and what several buttons would have asked as one single-choice question; it hands over no schema |
| `report-components` | `columns`, `tabs`, `divider`, `callout`, `key_values`, `stat`, `code`, `diff`, `copyable` and `table` |
| `charts` | `chart` and the part of an ECharts option it takes |

It answers `{ topic, guide, schemas }`: the topic's prose and, by name, the JSON Schema of each kind it covers (`page`
for the page object). Every kind a page takes is covered by exactly one topic, and the input fields and submitters by
none. A topic it does not have is refused, naming the
topics it has. Like every text aimed at the agents, the guide is English whatever the UI's language.

Console sessions and project coordinators are told to read the guide before their first page. The same catalogue
applies to `show_page` across agents. For the guidance on asking the user, see "The guidance on asking
the user" in `docs/product/launching-agents.md`.

## Checking a page when it is pushed

**A page holding a decision question or a form is refused first**, before any other check:

- a component of type `question`, at any depth, or a page read back with its stored decision questions: the refusal
  says that decision questions are asked with `ask_questions` (see `docs/product/questions-card.md`);
- an input field or a submitter (see "The page object" above), at any depth, sections, columns and tabs included: the
  refusal names the first one by its path, such as `body[0].children[1]`, and says that a page is a report and takes no
  input, that the user is asked with `ask_questions`, whose questions hold the same fields, and that what several
  buttons asked is a choice.

The daemon then checks the page against the schema of each component's kind before it stores it: the types, the
required properties, no property the kind does not list and no blank string where one is required. Beyond the schemas
it refuses a page unless:

- `columns` has 2 to 4 children;
- a table row has one cell per column;
- a chart's option stays within the subset and its cross-checks (see "Charts" below);
- no `visible_when` is set: a condition names an input field of the page, and a page holds none (see "Conditional
  display" below).

A page that fails is refused and nothing is stored or announced; the refusal is described in "Pushing a page" in
`docs/product/report-panel.md`. For a visible component of an unknown kind, the window shows a muted note in its place
naming the type and ignores the component's contents.

## Conditional display

A component's `visible_when: { "field": <name>, "equals": <string | number | boolean> }` shows it only while the input
field named `field` holds `equals`. A page pushed now holds no input field, so a condition there is refused. A page
stored with a form before keeps its conditions, which show and hide its parts as the values it shows say (see "Pages
stored with a form" below). Conditions on a question's fields are in "Conditional display" in
`docs/product/question-fields.md`.

## Layout

- **`section`**: groups `children` (at least one component) under an optional `heading` (see
  "Headings and titles" below).
- **`columns`**: its `children` side by side, one column each, 2 to 4 of them; a column of several components is a
  `section`. The columns stand side by side only once the page is wide enough — **2** from a page **448 px** wide, **3**
  from **576 px**, **4** from **768 px** — and one under another below that, as the panel can be narrow or floating
  whatever the window's width. A column whose content is hidden leaves no empty space; the shown columns share the
  width.
- **`tabs`**: `tabs`, a list of at least two `{ label, children }`, one shown at a time, the first to begin with, under a
  strip of underlined tabs.
- **`divider`**: a thin rule between blocks, usable anywhere a component is, with an optional `label` shown on the rule
  at its start.

### Headings and titles

The page's own headings and titles come in these levels, each drawn smaller than the one before:

1. the page's `title`;
2. a `section`'s `heading`;
3. the `heading` of a `section` inside another, at any depth;
4. the title of a table (its `caption`), a chart or a callout;
5. the `label` of a `code`, `diff` or `copyable` block, in gray.

A section with a heading that follows something has clearly more space above it than between its heading and what it
heads, so the heading stands with its own content. In `columns` this holds where the columns stand one under another;
side by side, they start at the same height.

## Content

- **`markdown`**: GitHub-flavoured Markdown in `text`, drawn by the application's own Markdown renderer (see
  `docs/product/markdown-documents.md`) in the Tailwind style whatever the Markdown style setting, with these rules for
  a page:
  - raw HTML is not rendered: it is shown as the plain text it was written as;
  - images render from a typed URL such as `data:image/jpeg;base64,…`. An external address, a bare file path or a
    `data:application/octet-stream` URL shows the description. To attach a file, see "Local image files" below.
  - click an embedded image, or focus it and press Enter or Space, to open the same snapshot in the image dialog (see
    "The image dialog" below). When the image is a web link, the image follows the link and an adjacent expand button
    opens the snapshot.
  - In the iOS app an image is tapped to open it; VoiceOver reads a piece of text holding images as one element, its
    blocks set apart and each image named by its description in its place, and offers its images and links as its
    actions in the text's order (a linked image's link by the image's description, then Show image for the image); an
    image linked to a relative address opens itself; and an SVG image, or one of more than 100
    million pixels, shows its description instead of being drawn.
  - a link to an absolute web or mail address opens in the system browser when the user clicks it, or, in the iOS app,
    inside the app where it is on the device's own loopback (see
    `docs/product/web-pages-on-a-device-in-the-ios-app.md`); a relative link or a link to a heading is plain text;
  - its headings start one level below the heading the block sits under.
- **`callout`**: a highlighted note: `text` as Markdown (as a `markdown` block's), an optional `title` drawn as a bold
  line above it, and `tone` — `info` (the default), `success`, `warning` or `danger` — which sets its colour and icon.
  Assistive technology is told the tone in words. A window draws a tone it does not know as `info`.
- **`key_values`**: `items`, a list of `{ key, value }` drawn as two columns, the value a string, a number or a boolean.
- **`stat`**: one figure: `label` above `value` (a number, or a string carrying its unit), and optionally `change` (as
  shown, such as "+12%"), `trend` (`up`, `down` or `flat`, drawn as an arrow and told to assistive technology in words)
  and `sentiment` (`positive`, `negative` or `neutral`, the default), which colours the change. A window draws and says
  nothing for a trend it does not know, and colours the change of a sentiment it does not know as `neutral`. Several
  stats in a `columns` make a row of figures.
- **`code`**: `code` highlighted for `language`, with an optional `label`, such as a file name, above it.
- **`diff`**: `diff`, a unified diff as `git diff` prints it, its added and removed lines tinted and its hunk headers
  marked, with an optional `label` above it.
- **`copyable`**: `text` to copy, with an optional `label` above it; drawn monospaced unless `monospace` is false, for
  prose.

**Blocks with text to copy.** A `code`, a `diff` and a `copyable` block are drawn on the code scheme's own surface of the
appearance in force, set apart from the panel, and carry a **copy button** floating over the block's top end corner,
which puts exactly the block's text on the clipboard (see "Copy buttons" in `docs/product/labels-and-tooltips.md`).
Code, a diff and monospaced copyable text keep their lines whole and
scroll sideways rather than wrapping, with the button fixed over the corner; prose copyable text wraps. Copying changes
nothing on the page, so it works on a read-only page too.

### The image dialog

An embedded image opened from a page's Markdown — a `markdown` block, a `callout`'s text, or the description of a
question or a field, or a question's images in the Questions card (see "Images" in `docs/product/questions-card.md`) — shows in the **image dialog**,
titled with the image's description, or a generic name where it has none. The image starts fitted to the view and can shrink to half that scale. Zoom and pan follow
`docs/product/zooming-images-in-the-file-viewer.md`, and start over for each image shown.

Below the title, the header shows the snapshot's format, original pixel dimensions and data size when available.
These details follow the current image and stay the same as the user zooms. A full-width groove separates the
header from the image.

For a file attached to a report or question, the header also shows the path the daemon resolved when it read the
file. **Copy path** copies the path as shown, including any `~` for the home directory. In the desktop application's
local window, **File manager** reveals the file and **Default application** opens it unless the system could launch
it. These actions use the file currently at that path, subject to the checks in "File paths" in
`docs/product/terminal-links.md`. The dialog keeps showing the saved snapshot even if the file changes or disappears.

An image with no recorded source has no path or file actions. This includes images embedded directly as data URLs,
older snapshots without a recorded path and attachments whose resolved path cannot be represented as Unicode.

Where the image is one of several, the dialog **steps through them** as the file viewer steps through files (see
"Moving between files" in `docs/product/file-viewer.md`): **Previous image** and **Next image** at the leading side of
its header, and the **Left** and **Right** arrow keys, mirrored under a right-to-left language and held back in the same
cases. They stop at either end rather than going round, the button towards the missing end disabled. The images
stepped through are:

- for a Markdown text, the embedded images of that one text — one block, one callout or one
  description — in the order they appear;
- for a question's images, that question's embedded images, in order.

With one image there are neither buttons nor keys.

### Local image files

A `markdown` or `callout` block can attach an image file by giving it a reference label in `image_files` and using
that label in `text`. The label belongs to that block and can contain 1–64 lowercase ASCII letters, digits, hyphens
or underscores.

```json
{
  "type": "markdown",
  "text": "![Build screenshot][shot]",
  "image_files": { "shot": "screenshots/build.png" }
}
```

An absolute path, or one under the home directory (`~/…`), names an image file anywhere on the machine the daemon runs
on, such as an agent's own temporary or scratch directory. A relative path starts at the session's registered working
directory — the project directory for a project session, the console's working directory for a console session — and
may lead out of it (`../shots/build.png`). It is not looked for in each worktree, nor in the directory the agent's
shell happens to be in: an agent working in a worktree names that worktree's files by absolute path.

The file is then found by the same rules as a path link in the session's terminal, with the time limits a click that
looks a path up has there (see "File paths" in `docs/product/terminal-links.md`). In particular, symbolic links are
followed; a network or device path is refused without being looked at; and a file under a shared temporary directory,
unless it belongs to the session's project kept there, is accepted only when it, and every folder from that directory
down to it, belongs to the user the daemon runs as and is closed to writes by others. Each attachment must be a file,
not a folder. The supported formats are PNG, JPEG, GIF, WebP, BMP, ICO, AVIF and SVG, identified from their contents.
SVG requires a root element in the SVG namespace and excludes documents with a DOCTYPE.

A push accepts up to 30 file bindings across all blocks. The page must fit the **2 MiB** request limit
with its images embedded. The daemon stores the images as Markdown reference definitions with typed data URLs. The historical page
continues to show the same image after the file changes or is deleted. A failed attachment refuses the whole page.

## Tables

`table` takes `columns`, a list of `{ label, align? }`, and `rows`, each an array of one plain value per column in the
columns' order: a string, a number, a boolean, or `null` for an empty cell. An optional `caption` is the table's title
(see "Headings and titles" above). It stands outside the table's card, right above the search field or, without one, the
table. The header row has a fill of its own across the whole card, which sets it apart from the page and from the rows.

- **Alignment**: `align` is `start` or `end`. Left out, a column whose non-empty cells are all numbers sits at the end,
  and any other at the start.
- **Cells**: a number is formatted for the UI's language and a boolean shown as its word for yes or no (see "Language
  and direction in a page" below). A cell's text wraps at word breaks; a table wider than the page scrolls sideways
  inside its frame.
- **Sorting**: unless `sortable` is false, pressing a column's header sorts the rows by it, ascending, and pressing it
  again reverses the order. Numbers sort by value, text in the order of the UI's language with runs of digits read as
  numbers, and booleans false before true; in a column of mixed values numbers come first, then text, then booleans.
  Empty cells stay last either way, and rows that tie keep the order the session gave them, which is also the order
  before the user sorts.
- **Filtering**: unless `filterable` is false, a search field above the table keeps the rows with a cell containing the
  text typed, as shown or as given, whatever the letter case. While a filter is in force a line says how many of the
  rows are shown, and assistive technology hears it; with no row matching, the table's body is an empty state in the
  compact row's form saying no rows match (see "The compact row" in `docs/product/empty-states.md`).
- On a page with more than one table, each table's filter field and sort buttons are named after its caption, or its
  number among the page's tables, so one table's are told from another's.

Sorting and filtering change only what is shown, never the page, so they work on a read-only page too.

A new page starts with its own table settings. When an older daemon revises a page in place, a table in the same
position keeps its sort and filter across row updates. Changing the caption or columns clears both. Disabling
sorting or filtering clears that setting even if a later update restores the control.

## Pages stored with a form

A page pushed before pages became read-only may hold a form: input fields of the kinds a question's fields take (see
"The kinds" in `docs/product/question-fields.md`), with their `visible_when`, `submit` and `choices` submitters, and
decision questions. It still shows, in every window, and takes no submission (see "Every page is read-only" in
`docs/product/report-panel.md`):

- **A page never submitted** shows each field holding its default, and draws no submitter.
- **A page submitted** shows each field holding the value it was submitted with, which is stored with the page, and
  draws its submitters unavailable, the one that sent it highlighted as the submission names it (a `submit` with no
  `name` is always highlighted, since the submission does not name it); the panel's header shows the "Submitted"
  badge (see "Paging through the history" in `docs/product/report-panel.md`). `list_pages` reads that submission back
  with the page.
- **Its conditions** show and hide its parts as those values say.
- **A decision question** shows as its choice, a `radio`, or `checkboxes` for a multiple choice, its presets with their
  descriptions and Recommended badge and **Other** last (value `__other__`), in the UI's language; under it the note
  (`<name>_note`), labelled with the question's note label, while a preset is chosen, or the written answer
  (`<name>_answer`), labelled "Your answer" in the UI's language with the question added to its accessible name, while
  Other is.

**Locked fields.** Every field of such a page is drawn as a value to read rather than a control to use: text at full
strength, a text field's value still selectable, and nothing that takes a press; a date field's calendar does not open.
A field shows its value or nothing: no placeholder, a drop-down's default one included, and an empty date or time field
shows as an empty field rather than its segments' prompts. A drop-down keeps its label at full strength, like every
other locked field's, and has no clear button. A `textarea` is as tall as its value, between its `rows` and 12 lines
(see "A multi-line text field's height" in `docs/product/multi-line-text-fields.md`).

A page read back with its form cannot be pushed again as it is: `show_page` refuses it (see "Checking
a page when it is pushed" above).

## Charts

`chart` draws an interactive chart with ECharts inside the page. `option` is an ECharts option, limited to an
allow-listed subset; `height` sets its height, from **160** to **720** px, **320** when left out, and it takes the
page's width. `summary` is a sentence saying what the chart shows: a screen reader reads the chart as one image named
by it, else by the title's text, else by the word for a chart in the UI's language.

**The subset**, every property beyond it refused with its path:

- `series` (required): `line`, `bar`, `pie`, `scatter`, `radar`, `heatmap`, `funnel` and `gauge`, each with its own
  data and shaping options, such as `stack`, `smooth`, `areaStyle`, `label`, `radius` or `roseType`;
- components: `title`, `legend`, `tooltip` (`trigger` `item` or `axis`), `grid`, `xAxis` and `yAxis` (`category`,
  `value`, `time` or `log`), `radar`, `dataZoom` and `visualMap`, each with the properties that shape data and layout.

Left out of the subset, so refused: every colour, font, background and style; every option that writes a string as HTML
— any `formatter`, `rich` text, the HTML tooltip — so every string in a chart is drawn as plain text, without its Markdown marks; everything that
loads or opens an address — image symbols and patterns, `graphic`, a title's `link`; and `dataset`, `toolbox`, `geo`
and maps. Every series names its `type`; a series on axes (`line`, `bar`, `scatter`, `heatmap`) needs `xAxis` and
`yAxis`, and the two it is drawn on in one grid; a `radar` series needs a `radar` with its `indicator`; a `heatmap`
needs a `visualMap` and two `category` axes; and every `gridIndex`, `xAxisIndex`, `yAxisIndex`, `radarIndex` and
`seriesIndex` names one the option has.

**The colours are the app's**, from the appearance in force, never the option's, since a session cannot know which
appearance its chart will be read in: the series take a fixed palette of eight hues in their order, never by rank,
each hue stepped for the light and for the dark appearance and chosen to stay apart under colour-vision deficiency; a
`visualMap` shades with a one-hue ramp from near the surface to strong; text, axes and grid lines take the interface's
own colours, and the text the system font. The tooltip is drawn inside the chart, as text, on the colours of a floating
surface. The chart is redrawn when the appearance changes, and is not animated when the system asks for reduced
motion.

**The layout is the app's too**: the title sits at the top, a horizontal legend right under it, scrolling rather than
wrapping when its names do not fit, and the plotting area below both, so none lies on another at any width. In a chart
narrower than **480 px** a legend set at the side moves under the title as well, and a pie or a funnel is centred below
it.

**Interactions** are ECharts' own — a tooltip on hover, turning series on and off from the legend and, where the option
has a `dataZoom`, zooming — and they are the pointer's alone; the numbers a keyboard user needs belong in a table or a
key-value block beside the chart. The chart library loads the first time a page shows a chart; meanwhile, and where an
option cannot be drawn, the chart's box keeps its height, and a chart that cannot be drawn says so in it.

In the iOS app a tap on a chart shows the tooltip of what is under the finger, and a tap on the same place puts it away;
so does a tap where the chart shows nothing, unless its axis scrolls. A drag that starts on a chart scrolls the page, or
the chart where its axis scrolls. The text on the axes grows with the device's text size, up to a limit. Where the
labels of an axis no longer fit, fewer are shown and long names wrap; the tooltip gives the name and the values in full,
at the device's text size, and a screen reader reads it as the chart's value.

## Language and direction in a page

The words of a page — its title, headings, labels, options, Markdown and cells — are the session's and are shown as
written; the short ones take a small part of Markdown (see `docs/product/text-markdown.md`). Everything Octoboard supplies follows the UI's language (see "What follows the language" in
`docs/product/language.md`): a stored form's submit button's default text and the labels of its decision questions'
Other and written answer, the words for yes and no in a cell, the table's filter, count and empty state, the copy button's name and
the states the panel shows. Numbers in a key-value list, a stat or a table are formatted for the UI's language.

The page's layout follows the UI's direction and is mirrored under a right-to-left language (see
`docs/product/right-to-left-layout.md`). Each block of the session's text takes the direction of its own text, while its
alignment follows the UI, so a left-to-right paragraph in a right-to-left page reads from the left yet lines up with the
headings around it. Code and a diff always read left to right, with their copy button at their right-hand end.
